#!/usr/bin/env bash
#
# Posts this package's releases in the Langsys Logs channel in Mattermost as the langsys bot (SDK
# spec REL-1): each version the release run publishes, and each release run that fails.
#
#   _dev_/announce-release.sh --release <tag>   announce the release the run has just made, read
#                                               back with `gh api …/releases/tags/<tag>`
#   _dev_/announce-release.sh <release.json>    announce the release in the file, written as
#                                               {"release": …} (the dry run, and by hand)
#   _dev_/announce-release.sh --failed <job>    post that the release run failed in <job>
#
#   MATTERMOST_BASE_URL        the Mattermost API root, ending in /api/v4
#   MATTERMOST_BOT_TOKEN       the langsys bot's token
#   MATTERMOST_BOT_CHANNEL_ID  the Langsys Logs channel
#   DRY_RUN=1                  print the payload instead of posting it. A dry run is handed only
#                              whether each secret is set ("true" or "false", as
#                              `${{ secrets.X != '' }}` gives it), never a value.
#   GITHUB_REPOSITORY          owner/repo, for the links; package.json's repository when it is not
#                              set.
#   GITHUB_RUN_ID              the run, for its page and its duration; with no run, the post has
#                              no Duration line.
#   RELEASE_VERSION            with --failed, the version the run was releasing, empty before the
#                              run had one.
#
# The posts are laid out as the Langsys API's deploy notice is (MattermostService's
# _formatDeployMessage in langsys): a heading with the package, an icon and the outcome, the facts
# as lines of a code-formatted label and its value, then the changes. Of a release only tag_name
# and body are read, and it posts
#
#   ##### <package> - :rocket: Release v<version> successful
#   `Version` <version>
#   `Registry` [npm](<the version on npm>)
#   `Release notes` [GitHub](<the release>)
#   `Duration` <seconds>s
#
#   **Changes:**
#   <the release notes, cut at 3,000 code points>
#
# Empty notes leave out the blank line and the Changes line, so the post ends at its last fact.
# The notes come last, so a code block or a list the cut leaves open runs to the end of the post
# and never reaches the links. Nothing is appended to close it: whether a cut leaves a block open
# depends on CommonMark's whole reading of list items, and a closing fence written where none was
# open would open one.
#
# A failed run posts "##### <package> - :rotating_light: Release v<version> failed", or "Release
# failed" with no Version line before the run had a version, then `Version`, `Failed at` with the
# job that failed, `Run` with a link to the run's page, and `Duration`. A run on a HEAD that
# carries [bump:none], which releases nothing, posts no failure.
#
# The duration is the whole seconds from the run's start (run_started_at, read with `gh api
# …/actions/runs/<run id>`, which needs actions: read) to the post. A read that fails, or finds no
# run, leaves the Duration line out. A dry run reads its own run's start the same way.
#
# A real run never fails: a post that cannot be made is a ::warning:: and the release stands. A
# dry run fails when it cannot build the payload, so CI shows a script that no longer builds one.
# The notes reach no command as an argument or an environment variable, where Linux allows 128
# KiB and notes can hold 125,000 characters: jq reads them from the release's file. No secret is
# printed or passed as an argument: jq reads the channel from its environment, and curl reads the
# URL and the token from a config file a shell builtin writes.
#
# ANNOUNCE_NPM_WINDOW, ANNOUNCE_NPM_READ_LIMIT and ANNOUNCE_NPM_INTERVAL (whole seconds; 300, 30
# and 10) are how long a real run waits for npm to list the version, how long one read of the
# registry or of the run may take, and how long it pauses between reads. Tests shorten them.

set -uo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
window="${ANNOUNCE_NPM_WINDOW:-300}"
read_limit="${ANNOUNCE_NPM_READ_LIMIT:-30}"
interval="${ANNOUNCE_NPM_INTERVAL:-10}"
dry_run=""
[ "${DRY_RUN:-}" = 1 ] && dry_run=1

failed=""
failed_job=""
release_tag=""
event=""
case "${1:-}" in
    --failed) failed=1 failed_job="${2:-release}" ;;
    --release) release_tag="${2:-}" ;;
    *) event="${1:-}" ;;
esac

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# Stops without posting. A real run warns and succeeds, since the release itself stands; a dry
# run fails.
give_up() {
    if [ -n "$dry_run" ]; then
        echo "announce-release: $1" >&2
        exit 1
    fi
    if [ -n "$failed" ]; then
        echo "::warning::The failed release was not posted in Langsys Logs: $1"
    else
        echo "::warning::The release was not announced in Langsys Logs: $1"
    fi
    exit 0
}

# A warning on a runner, plain text elsewhere.
warn() {
    if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::warning::$1"; else echo "Warning: $1"; fi
}

# Runs a command with its output in a file, ended by the clock after $1 seconds whatever it is
# doing, so a registry or an API that stalls cannot hold the step until its limit, however slow
# the runner is. SECONDS counts whole seconds, so the deadline is one past the limit: the command
# runs at least $1 seconds and at most one more. Its status is the command's, or a failure when
# the clock ended it.
bounded() {
    local limit="$1" out="$2" pid ends_at
    shift 2
    ends_at=$((SECONDS + limit + 1))
    "$@" >"$out" 2>/dev/null </dev/null &
    pid=$!
    while kill -0 "$pid" 2>/dev/null; do
        if [ "$SECONDS" -ge "$ends_at" ]; then
            kill "$pid" 2>/dev/null
            break
        fi
        sleep 0.1
    done
    wait "$pid" 2>/dev/null
}

# The whole seconds since this run started, from its run_started_at, or nothing when there is no
# run or its start cannot be read.
run_duration() {
    [ -n "${GITHUB_RUN_ID:-}" ] || return 0
    bounded "$read_limit" "$tmp/run.json" gh api "repos/$repo/actions/runs/$GITHUB_RUN_ID" || return 0
    local seconds
    seconds="$(jq -r '.run_started_at | strings | sub("\\.[0-9]+"; "") | fromdateiso8601
        | now - . | floor | if . < 0 then 0 else . end' "$tmp/run.json" 2>/dev/null)"
    [[ "$seconds" =~ ^[0-9]+$ ]] && printf '%s' "$seconds"
}

# A merge that carries [bump:none] releases nothing, so nothing of it failed to release. The plan
# says so in a word, so a plan that never ran, or failed, leaves the failure posted.
if [ -n "$failed" ] && [ "$(node "$root/_dev_/release-plan.mjs" --withheld)" = withheld ]; then
    echo "HEAD carries [bump:none] and releases nothing, so its failure is not posted."
    exit 0
fi

package="$(jq -r '.name' "$root/package.json")"
repo="${GITHUB_REPOSITORY:-$(jq -r '.repository.url // ""
    | (capture("github\\.com[:/](?<r>[^/]+/[^/]+?)(\\.git)?$") | .r) // ""' "$root/package.json")}"
[ -n "$repo" ] || give_up "there is no GitHub repository to link to"

# A dry run counts "false" as missing; a real run, only an empty value.
missing=""
for name in MATTERMOST_BASE_URL MATTERMOST_BOT_TOKEN MATTERMOST_BOT_CHANNEL_ID; do
    value="${!name:-}"
    if [ -z "$value" ] || { [ -n "$dry_run" ] && [ "$value" = false ]; }; then
        missing="${missing:+$missing, }$name"
    fi
done
if [ -n "$missing" ] && [ -z "$dry_run" ]; then
    give_up "this run has no $missing"
fi

if [ -n "$failed" ]; then
    # The package, the version once the run had one, the job that failed, the run's page and how
    # long the run took.
    [ -n "${GITHUB_RUN_ID:-}" ] || give_up "this run has no GITHUB_RUN_ID to link to"
    version="${RELEASE_VERSION:-}"
    duration="$(run_duration)"
    payload="$(jq -nc --arg package "$package" --arg version "$version" --arg job "$failed_job" \
        --arg run_id "$GITHUB_RUN_ID" --arg run "${GITHUB_SERVER_URL:-https://github.com}/$repo/actions/runs/$GITHUB_RUN_ID" \
        --arg duration "$duration" --arg dry_run "$dry_run" '{
        channel_id: (if $dry_run == "" then $ENV.MATTERMOST_BOT_CHANNEL_ID else "<MATTERMOST_BOT_CHANNEL_ID>" end),
        message: (
            "##### \($package) - :rotating_light: Release\(if $version == "" then "" else " v" + $version end) failed\n"
            + (if $version == "" then "" else "`Version` \($version)\n" end)
            + "`Failed at` \($job)\n"
            + "`Run` [\($run_id)](\($run))"
            + (if $duration == "" then "" else "\n`Duration` \($duration)s" end)
        )
    }' 2>/dev/null)" && [ -n "$payload" ] || give_up "the post could not be built"
else
    # The release as the run made it, read back from GitHub into a file, so its notes reach jq as
    # a file and never as an argument.
    if [ -n "$release_tag" ]; then
        gh api "repos/$repo/releases/tags/$release_tag" >"$tmp/release.json" 2>/dev/null &&
            jq '{release: .}' "$tmp/release.json" >"$tmp/event.json" 2>/dev/null ||
            give_up "GitHub did not answer with the release $release_tag"
        event="$tmp/event.json"
    fi
    [ -n "$event" ] && [ -f "$event" ] || give_up "there is no release file to read"
    tag="$(jq -r '.release.tag_name | strings' "$event" 2>/dev/null)" ||
        give_up "the release file cannot be read"
    [ -n "$tag" ] || give_up "the release names no tag"
    version="${tag#v}"
    [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || give_up "the release's tag is not a version tag"

    # Whether npm lists the version, from one read of the registry, ended by the clock after
    # $read_limit seconds whatever npm is doing.
    npm_lists_version() {
        bounded "$read_limit" "$tmp/npm-view" \
            npm view "$package@$version" version --prefer-online --fetch-retries=0 --fetch-timeout=20000
        [ "$(cat "$tmp/npm-view")" = "$version" ]
    }

    # `npm publish` returns before every registry read lists the version, so a real run waits
    # until npm lists it, and someone installing from the post gets the version it names. After
    # the window it announces anyway, with a warning, since the publish succeeded. A dry run reads
    # once.
    if [ -n "$dry_run" ]; then
        if npm_lists_version; then
            echo "npm lists $package@$version."
        else
            echo "npm does not list $package@$version. A release run waits up to $window seconds for it, then posts."
        fi
    else
        deadline=$((SECONDS + window))
        until npm_lists_version; do
            left=$((deadline - SECONDS))
            if [ "$left" -le 0 ]; then
                warn "npm did not list $package@$version within $window seconds; announcing it anyway."
                break
            fi
            sleep $((left < interval ? left : interval))
        done
    fi

    # The payload Mattermost's POST /posts takes. The notes lose their carriage returns and
    # trailing whitespace, in linear time, then are cut at 3,000 code points: jq's regular
    # expressions slow sharply as their matches grow, so they see only the cut text. Every @
    # before all, channel or here, in any letter case and whatever follows, gets a zero-width
    # space after it as written, so a release never notifies the whole channel; other @ words are
    # left alone. Mattermost decodes character references, each ending in ;, before it looks for
    # mentions, so the @ counts as itself, as &#64; or &#x40; with any leading zeros, or as
    # &commat;, and each letter as itself or as its numeric reference. A reference without its ;
    # is plain text there and is left as written. A dry run shows the channel by its secret's name.
    # The duration runs to the post, so it is read after the wait for npm.
    duration="$(run_duration)"
    payload="$(jq -c --arg package "$package" --arg version "$version" --arg tag "$tag" \
        --arg repo "$repo" --arg duration "$duration" --arg dry_run "$dry_run" '
        def trim_end:
            explode as $c
            | (first(range(($c | length) - 1; -1; -1) | select($c[.] | IN(9, 10, 11, 12, 32) | not)) // -1) as $last
            | $c[0:$last + 1] | implode;
        def cut($n): if length > $n then .[0:$n] + "…" else . end;
        def hex: [(. / 16 | floor), (. % 16)] | map("0123456789abcdef"[.:. + 1]) | add;
        def letter: explode[0] as $c | [$c, $c - 32]
            | "(?:" + ([$c] | implode) + (map("|&#0*\(.);|&#x0*\(hex);") | add) + ")";
        def mention_word: ["all", "channel", "here"] | map(split("") | map(letter) | add) | join("|");
        def quiet_mentions:
            gsub("(?<at>@|&#0*64;|&#x0*40;|&commat;)(?=" + mention_word + ")"; "\(.at)\u200b"; "i");

        (.release.body | if type == "string" then . else "" end
            | split("\r") | join("") | trim_end | cut(3000) | quiet_mentions) as $notes
        | {
            channel_id: (if $dry_run == "" then $ENV.MATTERMOST_BOT_CHANNEL_ID else "<MATTERMOST_BOT_CHANNEL_ID>" end),
            message: (
                "##### \($package) - :rocket: Release v\($version) successful\n"
                + "`Version` \($version)\n"
                + "`Registry` [npm](https://www.npmjs.com/package/\($package)/v/\($version))\n"
                + "`Release notes` [GitHub](https://github.com/\($repo)/releases/tag/\($tag))"
                + (if $duration == "" then "" else "\n`Duration` \($duration)s" end)
                + (if $notes == "" then "" else "\n\n**Changes:**\n" + $notes end)
            )
        }' "$event" 2>/dev/null)" && [ -n "$payload" ] || give_up "the post could not be built from the release"
fi

if [ -n "$dry_run" ]; then
    if [ -n "$missing" ]; then
        warn "This run has no $missing. A release run without all three posts nothing."
    else
        echo "MATTERMOST_BASE_URL, MATTERMOST_BOT_TOKEN and MATTERMOST_BOT_CHANNEL_ID are set for this run."
    fi
    # The notes print as written, and on a runner a line of them starting with :: would run as a
    # workflow command, so commands are off while they print.
    resume="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
    echo "::stop-commands::$resume"
    echo "A release run posts this to Langsys Logs:"
    echo
    jq -r .message <<<"$payload"
    echo
    echo "Payload:"
    printf '%s\n' "$payload"
    echo "::$resume::"
    exit 0
fi

# curl reads the URL and the token from a config file written by printf, a builtin, so neither is
# ever an argument the process list shows. Its own error output is silenced, since it names the
# host.
config_value() {
    local value="${1//\\/\\\\}"
    printf '"%s"' "${value//\"/\\\"}"
}
status="$(printf '%s' "$payload" | curl -q -s -o /dev/null -w '%{http_code}' \
    --connect-timeout 10 --max-time 30 \
    -K <(printf 'url = %s\nheader = %s\n' \
        "$(config_value "${MATTERMOST_BASE_URL%/}/posts")" \
        "$(config_value "Authorization: Bearer $MATTERMOST_BOT_TOKEN")") \
    -H 'Content-Type: application/json' --data-binary @- 2>/dev/null)"
case "$status" in
    2??)
        if [ -n "$failed" ]; then
            echo "Posted in Langsys Logs that the release of $package${version:+ $version} failed in $failed_job."
        else
            echo "Announced $package $version in Langsys Logs."
        fi
        ;;
    000 | "") give_up "Mattermost could not be reached" ;;
    *) give_up "Mattermost answered HTTP $status" ;;
esac
