local options = {
  { label = "Default", value = "default", glyph = "keyboard" },
  { label = "Gaming", value = "gaming", glyph = "device-gamepad-2" },
}
local index = { default = 0, gaming = 1 }
local switchCommand = [[
  printf '{"ChangeLayer":{"new":"%s"}}\n{"RequestCurrentLayerName":{}}\n' "$1" |
    socat -t 1 -T 2 STDIO UNIX-CONNECT:/run/kanata-profile.sock
]]

local pending
local failed = false
local opened = false

local function render()
  if not opened then
    return
  end

  local layer = noctalia.state.get("layer") or ""
  local rows = {
    ui.label({ text = "Keyboard profile", fontWeight = "bold" }),
  }
  if index[layer] then
    table.insert(rows, ui.segmented({
      options = options,
      selectedIndex = index[pending or layer],
      enabled = pending == nil,
      onChange = "choose",
    }))
  end

  local message
  if layer == "" then
    message = "Cannot reach Kanata. Reconnecting…"
  elseif not index[layer] then
    message = "Current layer: " .. layer
  elseif failed then
    message = "Kanata did not confirm the switch. Try again."
  end
  if message then
    table.insert(rows, ui.label({ text = message, fontSize = 12, maxWidth = 220, maxLines = 2 }))
  end

  panel.render(ui.column({ gap = 6, align = "start" }, rows))
end

local function confirmed(result, target)
  if not result or result.exitCode ~= 0 then
    return false
  end
  for line in result.stdout:gmatch("[^\r\n]+") do
    local reply = noctalia.json.decode(line)
    if type(reply) == "table" and reply.CurrentLayerName then
      return reply.CurrentLayerName.name == target
    end
  end
  return false
end

function choose(_, target)
  local layer = noctalia.state.get("layer")
  if pending or not index[target] or not index[layer] or target == layer then
    return
  end

  pending = target
  failed = false
  render()
  local function finish(result)
    pending = nil
    failed = noctalia.state.get("layer") ~= target and not confirmed(result, target)
    render()
  end
  if not noctalia.runAsync({ "/bin/sh", "-c", switchCommand, "kanata-switch", target }, finish) then
    finish(nil)
  end
end

function onOpen()
  opened = true
  failed = false
  render()
end

function onClose()
  opened = false
end

noctalia.state.watch("layer", function()
  failed = false
  render()
end)
