noctalia.state.set("layer", "")

if noctalia.commandExists("socat") then
  noctalia.runStream([[
    while :; do
      socat -u UNIX-CONNECT:/run/kanata-profile.sock STDOUT 2>/dev/null
      printf '\ndisconnected\n' || exit
      sleep 2
    done
  ]], function(line)
    if line == "disconnected" then
      noctalia.state.set("layer", "")
      return
    end
    local event = noctalia.json.decode(line)
    if type(event) == "table" and event.LayerChange then
      noctalia.state.set("layer", event.LayerChange.new)
    end
  end)
end
