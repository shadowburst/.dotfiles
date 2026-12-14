local glyphs = { default = "keyboard", gaming = "device-gamepad-2" }

local function showLayer(layer)
  if not layer or layer == "" then
    barWidget.setGlyph("keyboard-off")
    barWidget.setTooltip("Kanata is unavailable. Click to open keyboard profiles.")
    return
  end

  local name = layer:gsub("^%l", string.upper)
  barWidget.setGlyph(glyphs[layer] or "keyboard")
  barWidget.setTooltip("Kanata profile: " .. name .. ". Click to switch.")
end

barWidget.setText("")
showLayer(noctalia.state.get("layer"))
noctalia.state.watch("layer", showLayer)

function onClick()
  noctalia.togglePanel("pbaudry/kanata-profiles:picker")
end
