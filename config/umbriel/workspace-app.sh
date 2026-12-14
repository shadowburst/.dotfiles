workspace=$(umbriel workspaces --json | jq -r '.[] | select(.focused) | .name')

case "$workspace" in
  1) exec "${BROWSER:-brave-origin}" ;;
  2) exec herdr-app ;;
  3) exec discord ;;
  4) exec "${TERMINAL:-kitty}" -e yazi ;;
  5) exec steam ;;
  6) exec gimp ;;
  7) exec "${TERMINAL:-kitty}" ;;
esac
