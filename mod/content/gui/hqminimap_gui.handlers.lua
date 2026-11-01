-- Handlers of hqminimap_gui: this file is ours (TFUI creates it once and never rewrites it).
-- react.onStep MUST be registered during the Window recipe render, on EVERY render (hooks
-- model): from an onClick it attaches to the Button and never ticks. The ProgressBar `value`
-- expression (evaluated in the Window render) calls handlers.bindWindow, which installs it.

local handlers = {}

local refs = { progress = nil, status = nil }
local pumpLogged = false

local function requireHq(path)
	local ok, mod = pcall(function()
		return ug_require(path)
	end)
	if not ok or mod == nil then
		print("[hqminimap] ug_require failed " .. path .. ": " .. tostring(mod))
		return nil
	end
	return mod
end

local function i18nMod()
	return requireHq "hqminimap::/gui/hqminimap_i18n.lua"
end

--- Translated UI string (used by the TFUI texts: handlers.t("export_button")).
function handlers.t(key, ...)
	local i18n = i18nMod()
	return i18n ~= nil and i18n.t(key, ...) or key
end

local function settingsMod()
	return requireHq "hqminimap::/gui/hqminimap_settings.lua"
end

--- Push settings progress / status into the window state (coarse progress steps).
local function syncState()
	local settings = settingsMod()
	if settings == nil then
		return
	end
	if refs.progress ~= nil then
		local p, cur = settings.getProgress(), refs.progress:old()
		if (p >= 1 and cur < 1) or (p <= 0 and cur > 0) or math.abs(p - cur) >= 0.02 then
			refs.progress:set(p)
		end
	end
	if refs.status ~= nil then
		local s = settings.getStatus()
		if s ~= refs.status:old() then
			refs.status:set(s)
		end
	end
end

local function setStatus(text)
	local settings = settingsMod()
	if settings ~= nil then
		settings.setStatus(text)
	end
	print("[hqminimap] " .. tostring(text))
	syncState()
end

-- Live data, app commands and the scan lighting: ticked by the mod-button pump (always displayed),
-- so they run with the window closed; the window pump only takes over when the button pump is not running.
local buttonPumpFrame = 0
-- buttonPumpFrame seen at the previous window step.
local windowPumpFrame = 0

--- Last react handle seen by a pump: lets live commands open in-game windows (selectEntity).
local lastReact = nil

local function liveTick()
	local live = requireHq "hqminimap::/gui/hqminimap_live_export.lua"
	if live ~= nil then
		local ok, err = pcall(live.tick, lastReact)
		if not ok then
			print("[hqminimap] live tick error: " .. tostring(err))
		end
	end
end

--- One frame of work: live data / commands, then the scan lighting's safety restore.
local function pump()
	liveTick()
	local lighting = requireHq "hqminimap::/gui/hqminimap_lighting.lua"
	if lighting ~= nil then
		pcall(lighting.tick)
	end
	pcall(syncState)
end

local buttonPumpLogged = false

--- Mod-button icon (TFUI: ImageView path = handlers.buttonIcon(react); mod/content/gui/icons, the
--- @2x file is picked on high-DPI screens like the game's own icons). The button is always
--- displayed, so its recipe also installs a step pump: live data / commands keep running with the
--- window closed.
function handlers.buttonIcon(react)
	if react ~= nil then
		lastReact = react
	end
	if react ~= nil and type(react.onStep) == "function" then
		local ok = pcall(function()
			react.onStep(function()
				buttonPumpFrame = buttonPumpFrame + 1
				pump()
			end)
		end)
		if ok and not buttonPumpLogged then
			buttonPumpLogged = true
			print("[hqminimap] button pump installed")
			local io_util = requireHq "hqminimap::/gui/hqminimap_io_util.lua"
			if io_util ~= nil then
				io_util.log("userdata " .. tostring(io_util.userdataFolder()) .. ", shared files in "
					.. io_util.SHARED_DIR .. "/" .. io_util.FILE_PREFIX .. "*.lua")
			end
		end
	end
	return "hqminimap::/gui/icons/hqminimap.tga"
end

local function onStep()
	-- The button pump did not tick since the previous window step: do its work from here.
	if buttonPumpFrame == windowPumpFrame then
		pump()
	end
	windowPumpFrame = buttonPumpFrame
end

--- Status line of the window (TFUI text: handlers.statusText(status)).
function handlers.statusText(status)
	local v = status ~= nil and status:old() or nil
	if v == nil or v == "" then
		return handlers.t("status_ready")
	end
	return v
end

--- Called from the ProgressBar value during the Window render: keeps the state refs and
--- (re)registers the window pump. Returns the progress value to display.
function handlers.bindWindow(react, progress, status)
	if react ~= nil and lastReact == nil then
		lastReact = react
	end
	refs.progress = progress
	refs.status = status
	if react ~= nil and type(react.onStep) == "function" then
		local ok, err = pcall(function()
			react.onStep(onStep)
		end)
		if not ok then
			print("[hqminimap] react.onStep threw: " .. tostring(err))
		elseif not pumpLogged then
			pumpLogged = true
			print("[hqminimap] window tick installed")
		end
		if type(react.onUnmount) == "function" then
			pcall(function()
				react.onUnmount(function()
					pumpLogged = false
				end)
			end)
		end
	end
	return progress ~= nil and progress:old() or 0
end

--- "Exporter la carte": map.lua + heightmap.lua for the HQminiMap app.
function handlers.onExport()
	local export_map = requireHq "hqminimap::/gui/hqminimap_export_map.lua"
	if export_map == nil then
		setStatus(handlers.t("status_module_missing", "export_map"))
		return
	end
	setStatus(handlers.t("status_exporting"))
	local ok, res = pcall(export_map.run)
	if not ok then
		setStatus(handlers.t("status_export_error", tostring(res)))
	elseif not res.ok then
		setStatus(handlers.t("status_export_error", tostring(res.error)))
	else
		setStatus(handlers.t("status_exported"))
	end
end

return handlers
