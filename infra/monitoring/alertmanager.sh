#!/bin/sh
# Starts Alertmanager with settings written from the environment (docker-compose.prod.yml):
#   ALERT_EMAIL               where alert emails go, sent through SMTP_URL from EMAIL_FROM
#   ALERT_SLACK_WEBHOOK_URL   a Slack incoming webhook
# With neither, alerts still show in Grafana but are not sent anywhere.
# "alertmanager.sh check" only writes the settings and checks them.
set -eu

# Written outside the data volume, as it may hold the SMTP password
CONFIG=/tmp/alertmanager.yml
[ -d /tmp ] && [ -w /tmp ] || CONFIG=/alertmanager/alertmanager.yml

# A YAML string in single quotes, with any single quote doubled
quote() {
    printf "'%s'" "$(printf '%s' "$1" | sed "s/'/''/g")"
}

# Turns %40 and the like back into characters, as in an SMTP_URL password
urldecode() {
    printf '%s' "$1" | awk '
        function hex(c) { return index("0123456789abcdef", tolower(c)) - 1 }
        {
            out = ""; s = $0
            while (match(s, /%[0-9A-Fa-f][0-9A-Fa-f]/)) {
                out = out substr(s, 1, RSTART - 1) sprintf("%c", hex(substr(s, RSTART + 1, 1)) * 16 + hex(substr(s, RSTART + 2, 1)))
                s = substr(s, RSTART + 3)
            }
            printf "%s", out s
        }'
}

email_settings() {
    # smtp://user:password@host:port or smtps://... (port 465, encrypted from the start)
    scheme=${SMTP_URL%%://*}
    rest=${SMTP_URL#*://}
    rest=${rest%%/*}
    rest=${rest%%\?*}
    case $rest in
        *@*) login=${rest%@*}; hostport=${rest##*@} ;;
        *) login=''; hostport=$rest ;;
    esac
    case $hostport in
        *:*) ;;
        *) if [ "$scheme" = smtps ]; then hostport=$hostport:465; else hostport=$hostport:587; fi ;;
    esac
    echo '    email_configs:'
    echo "      - to: $(quote "$ALERT_EMAIL")"
    echo "        from: $(quote "${EMAIL_FROM:-TraceLens <alerts@localhost>}")"
    echo "        smarthost: $(quote "$hostport")"
    echo '        send_resolved: true'
    if [ -n "$login" ]; then
        user=$(urldecode "${login%%:*}")
        password=''
        case $login in *:*) password=$(urldecode "${login#*:}") ;; esac
        echo "        auth_username: $(quote "$user")"
        echo "        auth_password: $(quote "$password")"
        # A password only goes over an encrypted connection: port 465, or STARTTLS on the others
        if [ "${hostport##*:}" = 465 ]; then echo '        require_tls: false'; else echo '        require_tls: true'; fi
    else
        # No login: a relay inside your network, which may not offer encryption
        echo '        require_tls: false'
    fi
}

{
    echo 'route:'
    echo '  receiver: tracelens'
    echo '  group_by: [alertname]'
    echo '  group_wait: 30s'
    echo '  group_interval: 5m'
    echo '  repeat_interval: 4h'
    echo 'receivers:'
    echo '  - name: tracelens'
    if [ -n "${ALERT_EMAIL:-}" ] && [ -n "${SMTP_URL:-}" ]; then email_settings; fi
    if [ -n "${ALERT_SLACK_WEBHOOK_URL:-}" ]; then
        echo '    slack_configs:'
        echo "      - api_url: $(quote "$ALERT_SLACK_WEBHOOK_URL")"
        echo '        send_resolved: true'
        echo "        title: '{{ if eq .Status \"firing\" }}{{ .CommonAnnotations.summary }}{{ else }}Resolved: {{ .CommonAnnotations.summary }}{{ end }}'"
        echo "        text: '{{ .CommonAnnotations.description }}'"
    fi
} > "$CONFIG"

if [ -z "${ALERT_EMAIL:-}" ] && [ -z "${ALERT_SLACK_WEBHOOK_URL:-}" ]; then
    echo 'Alertmanager: ALERT_EMAIL and ALERT_SLACK_WEBHOOK_URL are not set, so alerts show in Grafana but are not sent.'
elif [ -n "${ALERT_EMAIL:-}" ] && [ -z "${SMTP_URL:-}" ]; then
    echo 'Alertmanager: ALERT_EMAIL is set but SMTP_URL is not, so alerts cannot be emailed.'
fi

if [ "${1:-}" = check ]; then
    exec amtool check-config "$CONFIG"
fi
exec /bin/alertmanager --config.file="$CONFIG" --storage.path=/alertmanager "$@"
