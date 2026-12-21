#!/bin/sh
# Container start: if SMTP_HOST is set, point the image's sendmail (msmtp) at that mail relay, then start the server.
# Prefer to write your own msmtp settings? Leave SMTP_HOST empty and mount the file at /etc/msmtprc instead.
set -e

if [ -n "$SMTP_HOST" ]; then
  port="${SMTP_PORT:-587}"
  # The envelope sender: the bare address inside MAIL_FROM ("vQFA <noreply@example.com>" -> noreply@example.com).
  from="$(printf '%s' "${MAIL_FROM:-}" | sed -n 's/.*<\([^>]*\)>.*/\1/p')"
  [ -n "$from" ] || from="${MAIL_FROM:-}"
  umask 077
  {
    echo "account default"
    echo "host $SMTP_HOST"
    echo "port $port"
    echo "tls on"
    # Port 465 is TLS from the first byte; any other port (587, 25) upgrades with STARTTLS.
    if [ "$port" = 465 ]; then echo "tls_starttls off"; else echo "tls_starttls on"; fi
    echo "tls_trust_file /etc/ssl/certs/ca-certificates.crt"
    [ -n "$from" ] && echo "from $from"
    if [ -n "$SMTP_USER" ]; then
      echo "auth on"
      echo "user $SMTP_USER"
      # Read from the environment each time a mail is sent, so the password is never written to disk.
      echo 'passwordeval "printenv SMTP_PASSWORD"'
    fi
  } > "$HOME/.msmtprc"
  export SENDMAIL="${SENDMAIL:-/usr/sbin/sendmail}"
fi

exec "$@"
