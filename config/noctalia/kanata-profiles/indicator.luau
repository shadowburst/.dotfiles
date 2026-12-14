local function showLayer(layer)
  if not layer or layer == "" then
    barWidget.setText(barWidget.isVertical() and "?" or "Kanata offline")
    barWidget.setTooltip("Kanata is unavailable. Click to open keyboard profiles.")
    return
  end

  local name = layer:gsub("^%l", string.upper)
  barWidget.setText(barWidget.isVertical() and name:sub(1, 3):upper() or name)
  barWidget.setTooltip("Kanata profile: " .. name .. ". Click to switch.")
end

barWidget.setGlyph("keyboard")
showLayer(noctalia.state.get("layer"))
noctalia.state.watch("layer", showLayer)

function onClick()
  noctalia.togglePanel("pbaudry/kanata-profiles:picker")
end
