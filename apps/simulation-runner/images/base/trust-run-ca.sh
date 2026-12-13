# Sourced by the agent's entrypoint library and by the browser's start.

# The run's CA, which the run's proxy made when it started and wrote to
# /ca/run-ca.pem, mounted read-only (runtime LLD 5.2). The proxy decrypts
# every TLS connection a client completes with a certificate it signed, so
# every client has to trust it: the system store for curl, git, Go, Python's
# own clients and most CLIs; the NSS database under the user's home for
# Chromium; and three variables for the clients that read neither -- Node,
# Python's `requests`, and anything built on OpenSSL that is pointed at a
# file. Exported into the calling shell, so what it starts inherits them.
#
# A container started with no-new-privileges (an SDK setup's, which runs a
# customer's install scripts) has no sudo: the kernel stops it raising anyone
# to root. There the system store is left alone, and a bundle of the system's
# certificates and the run's in /tmp stands in for it, named by the variables
# below and by curl's and git's own (git's libcurl reads neither of the
# others).
#
# Its own file, because the browser image runs it too and has none of the
# agent's library: no /output, no agent to stop. It says on stderr what
# failed and returns non-zero; the caller decides what that means for its own
# run.
trust_run_ca() {
  local ca=/ca/run-ca.pem
  local nssdb="${HOME}/.pki/nssdb"
  local bundle=/etc/ssl/certs/ca-certificates.crt
  if grep -q '^NoNewPrivs:[[:space:]]*1$' /proc/self/status; then
    bundle=/tmp/argus-ca-bundle.pem
    cat /etc/ssl/certs/ca-certificates.crt "$ca" >"$bundle" \
      || { echo "writing a certificate bundle with the run's CA failed" >&2; return 1; }
    export CURL_CA_BUNDLE=$bundle
    export GIT_SSL_CAINFO=$bundle
  else
    sudo install -m 0644 "$ca" /usr/local/share/ca-certificates/argus-run-ca.crt \
      || { echo "copying the run's CA into the system store failed" >&2; return 1; }
    sudo update-ca-certificates >/dev/null \
      || { echo 'updating the system certificate store failed' >&2; return 1; }
  fi
  if [[ ! -f $nssdb/cert9.db ]]; then
    mkdir -p "$nssdb" && certutil -d "sql:$nssdb" -N --empty-password \
      || { echo "making the NSS database at $nssdb failed" >&2; return 1; }
  fi
  certutil -d "sql:$nssdb" -A -t 'C,,' -n argus-run-ca -i "$ca" \
    || { echo "adding the run's CA to the NSS database at $nssdb failed" >&2; return 1; }
  export NODE_EXTRA_CA_CERTS=$ca
  export SSL_CERT_FILE=$bundle
  export REQUESTS_CA_BUNDLE=$bundle
}
