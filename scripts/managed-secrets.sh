# shellcheck shell=bash
# Sourced by deploy.sh and sync-secrets.sh. Not executable on its own.
#
# The Worker secrets the deploy scripts manage. Only the names listed here are
# ever set on, or deleted from, the Worker. Any other Worker secret is left
# alone. The scripts read each one from a variable with the same name, which is
# empty when GitHub has no value for it.
#
# To add a secret: declare it in astro.config.mjs (env.schema), add it here,
# pass it in the workflows (docs/releases.md lists the places), then set it in
# the GitHub environment.
MANAGED_SECRETS=(
  RESEND_API_KEY
  TURNSTILE_SECRET
)

# The managed names as a JSON array.
managed_secrets_names_json() {
  printf '%s\n' "${MANAGED_SECRETS[@]}" | jq -R . | jq -sc .
}

# Prints the managed secrets that have a non-empty variable, as a JSON object.
# jq reads the environment itself, so no value is ever a command argument.
managed_secrets_from_env() {
  jq -nc --argjson managed "$(managed_secrets_names_json)" '
    env
    | with_entries(select(.key as $k | $managed | index($k)))
    | with_entries(select(.value | length > 0))
  '
}
