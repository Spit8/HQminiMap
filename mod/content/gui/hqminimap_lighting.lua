-- Capture lighting while the player records the scan in the game's Camera Tool (HQ-053): no clouds,
-- time of day frozen on the plan's hour and day (calendar stopped), then the player's lighting back.
-- Driven by the app (live command "lighting"): on when GridLab writes the scan, off when the app has
-- every frame. Restored by itself after AUTO_RESTORE_SEC, should the app never say off.
-- No clock (HQ-063): durations are counted in frames, at the game's frame rate measured by the app.

local io_util = ug_require "hqminimap::/gui/hqminimap_io_util.lua"

local M = {}

local DEFAULT_TIME_SEC = 36000
local DEFAULT_DAY_OF_YEAR = 171
local DEFAULT_CALENDAR_SPEED = 4000
-- The scan lighting never outlives a forgotten scan.
local AUTO_RESTORE_SEC = 15 * 60

local captureLight = { timeSec = DEFAULT_TIME_SEC, day = DEFAULT_DAY_OF_YEAR }
-- Clouds checked again this often while the scan lighting is on, s.
local REAPPLY_SEC = 2
local lastCheck = nil
local reapplied = 0
-- Player's lighting while the scan lighting is on (nil: off), and the frame it was set at.
local snapshot = nil
local onSince = nil
-- Frames counted by tick(); frames per second as measured by the app (setFps), 30 until known.
local frame = 0
local fps = 30

--- Frame rate of the game (live_export passes the one the app measured).
function M.setFps(v)
	v = tonumber(v)
	if v ~= nil and v >= 5 and v <= 240 then
		fps = v
	end
end

local function getCloudCoverage()
	local ok, v = pcall(function()
		return api.gui.rendering.getEnvironment().atmosphere.cloudCoverage
	end)
	if ok and type(v) == "number" then
		return v
	end
	-- The environment read can fail; the WORLD component carries the same coverage.
	local okW, w = pcall(function()
		return api.engine.getComponent(api.engine.util.getWorld(), api.type.ComponentType.WORLD)
	end)
	if okW and w and type(w.cloudCoverage) == "number" then
		return w.cloudCoverage
	end
	return nil
end

local function setCloudCoverage(value)
	if type(value) ~= "number" then
		return
	end
	pcall(function()
		local e = api.gui.rendering.getEnvironment()
		e.atmosphere.cloudCoverage = value
		api.gui.rendering.setEnvironment(e)
	end)
	pcall(function()
		api.cmd.sendCommand(api.cmd.makeScriptingSendEventCmd("", "CloudCoverage", "OnManualCloudCoverageChanged", value))
	end)
	pcall(function()
		api.cmd.sendCommand(api.cmd.makeGameSetCloudCoverageCmd(value))
	end)
end

local function setTimeOfDaySec(sec)
	if type(sec) ~= "number" then
		return
	end
	sec = math.floor(sec + 0.5)
	pcall(function()
		local e = api.gui.rendering.getEnvironment()
		e.atmosphere.timeOfDaySec = sec
		api.gui.rendering.setEnvironment(e)
	end)
	-- The command is what actually moves the sun (env field alone is not enough).
	pcall(function()
		api.cmd.sendCommand(api.cmd.makeGameSetTimeOfDayCmd(sec))
	end)
end

local function setTimeOfDayMode(mode)
	if mode == nil then
		return
	end
	pcall(function()
		api.cmd.sendCommand(api.cmd.makeScriptingSendEventCmd("", "GameTime", "SetMode", { mode = mode }))
	end)
end

local function setCalendarSpeed(millisPerDay)
	if type(millisPerDay) ~= "number" then
		return
	end
	pcall(function()
		api.cmd.sendCommand(api.cmd.makeGameSetCalendarSpeedCmd(math.floor(millisPerDay + 0.5)))
	end)
end

local function setDayOfYear(day)
	if type(day) ~= "number" then
		return
	end
	pcall(function()
		local e = api.gui.rendering.getEnvironment()
		e.atmosphere.dayOfYear = day
		api.gui.rendering.setEnvironment(e)
	end)
end

local function setSpeedup(speedup)
	if type(speedup) ~= "number" then
		return
	end
	pcall(function()
		api.cmd.sendCommand(api.cmd.makeGameSetSpeedCmd(math.floor(speedup + 0.5)))
	end)
end

--- Lighting / time state to restore after the capture.
local function lightingSnapshot()
	local snap = { cloud = getCloudCoverage() }
	pcall(function()
		local e = api.gui.rendering.getEnvironment()
		snap.timeOfDaySec = e.atmosphere.timeOfDaySec
		snap.dayOfYear = e.atmosphere.dayOfYear
	end)
	pcall(function()
		local gt = api.engine.getComponent(api.engine.util.getWorld(), api.type.ComponentType.GAME_TIME)
		if gt and type(gt.timeOfDaySec) == "number" then
			snap.timeOfDaySec = gt.timeOfDaySec
		end
	end)
	pcall(function()
		local ent = api.engine.system.gameScriptSystem.getEntityForGameScript("::/game_mechanics/game_time/game_time.gs")
		local gs = api.engine.getComponent(ent, api.type.ComponentType.GAME_SCRIPT)
		if gs and gs.state and gs.state.timeOfDayMode ~= nil then
			snap.timeOfDayMode = gs.state.timeOfDayMode
		end
	end)
	pcall(function()
		local sp = api.engine.getComponent(api.engine.util.getWorld(), api.type.ComponentType.GAME_SPEED)
		if sp then
			if type(sp.millisPerDay) == "number" then
				snap.millisPerDay = sp.millisPerDay
			end
			if type(sp.speedup) == "number" then
				snap.speedup = sp.speedup
			end
		end
	end)
	for _, key in ipairs({ "cloud", "timeOfDaySec", "dayOfYear", "timeOfDayMode", "millisPerDay", "speedup" }) do
		if snap[key] == nil then
			io_util.log("WARN lighting snapshot missing " .. key)
		end
	end
	return snap
end

--- Clouds 0, capture time of day frozen (Constant mode, calendar stopped).
local function applyCaptureLighting()
	setCloudCoverage(0)
	setTimeOfDaySec(captureLight.timeSec)
	setTimeOfDayMode("Constant")
	setCalendarSpeed(0)
	setDayOfYear(captureLight.day)
end

local function restoreLighting(snap)
	if snap == nil then
		return
	end
	setCloudCoverage(snap.cloud)
	setTimeOfDaySec(snap.timeOfDaySec)
	setTimeOfDayMode(snap.timeOfDayMode)
	if type(snap.millisPerDay) == "number" then
		setCalendarSpeed(snap.millisPerDay)
	else
		setCalendarSpeed(snap.calendarSpeed or DEFAULT_CALENDAR_SPEED)
	end
	setSpeedup(snap.speedup)
	setDayOfYear(snap.dayOfYear)
end

--- Scan lighting on (the player's lighting is saved the first time only).
function M.on(timeSec, day)
	captureLight = { timeSec = tonumber(timeSec) or DEFAULT_TIME_SEC, day = tonumber(day) or DEFAULT_DAY_OF_YEAR }
	if snapshot == nil then
		snapshot = lightingSnapshot()
	end
	onSince = frame
	local ok, err = pcall(applyCaptureLighting)
	io_util.log(string.format("lighting on: t=%ss day=%s%s", tostring(captureLight.timeSec), tostring(captureLight.day),
		ok and "" or (" error " .. tostring(err))))
	return ok, ok and nil or tostring(err)
end

--- The player's lighting back (nothing to do when the scan lighting is off).
function M.off(reason)
	if snapshot == nil then
		return true
	end
	local ok, err = pcall(restoreLighting, snapshot)
	snapshot, onSince = nil, nil
	io_util.log("lighting off (" .. tostring(reason or "app") .. ")" .. (ok and "" or (" error " .. tostring(err))))
	return ok, ok and nil or tostring(err)
end

function M.isOn()
	return snapshot ~= nil
end

--- Pump step: restores the lighting of a scan left on for AUTO_RESTORE_SEC; while it is on, the
--- game's weather may bring clouds back (or move the time): the capture lighting is set again as
--- soon as it drifts (checked every REAPPLY_SEC).
function M.tick()
	frame = frame + 1
	local now = frame
	if snapshot ~= nil and onSince ~= nil and now - onSince > AUTO_RESTORE_SEC * fps then
		M.off("timeout")
		return
	end
	if snapshot == nil or (lastCheck ~= nil and now - lastCheck < REAPPLY_SEC * fps) then
		return
	end
	lastCheck = now
	local cloud = getCloudCoverage()
	if type(cloud) == "number" and cloud > 0.001 then
		pcall(applyCaptureLighting)
		reapplied = reapplied + 1
		if reapplied <= 5 then
			io_util.log(string.format("lighting: clouds back (%.2f), set again", cloud))
		end
	end
end

return M
