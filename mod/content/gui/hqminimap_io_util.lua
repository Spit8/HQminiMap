-- Userdata I/O (GUI context only). TF3 sandbox: `io` is nil, the only write path is
-- app.saveUserdata(dir, name, table) → <userdata>/<dir>/<name>.lua (read by the HQminiMap app).
-- Since game build 40420/40423 a mod may only use the towns_industries, heightmaps and mod_presets
-- folders (any other one throws "The directory you trying to access is not available or invalid"),
-- so every file shared with the app is towns_industries/hqminimap_<name>.lua.

local M = {}

M.SHARED_DIR = "towns_industries"
M.FILE_PREFIX = "hqminimap_"

function M.resolveApp()
	local ok, candidate = pcall(function()
		return app
	end)
	if not ok or candidate == nil or type(candidate) == "boolean" then
		return nil
	end
	local okFn = pcall(function()
		return candidate.saveUserdata
	end)
	if not okFn or candidate.saveUserdata == nil then
		return nil
	end
	return candidate
end

--- Path separator of the userdata folder (for the path shown in the log): no system call (HQ-063).
local function sep(base)
	if type(base) == "string" and base:find("\\", 1, true) then
		return "\\"
	end
	return "/"
end

local function dirPath(appObj, directory)
	local ok, base = pcall(function()
		return appObj.getUserDataFolder()
	end)
	if not ok or type(base) ~= "string" or base == "" then
		return directory
	end
	if base:sub(-1) == "/" or base:sub(-1) == "\\" then
		return base .. directory
	end
	return base .. sep(base) .. directory
end

--- Files whose save failure was already logged (a live export retries every few seconds).
local saveErrorLogged = {}

--- Save a Lua table as <userdata>/towns_industries/hqminimap_<fileBase>.lua.
--- @return ok, info { directory, fileName, pathHint } or error string
function M.saveTable(fileBase, tbl)
	local appObj = M.resolveApp()
	if appObj == nil then
		return false, "app.saveUserdata unavailable (GUI context required)"
	end
	local fileName = M.FILE_PREFIX .. fileBase
	pcall(function()
		appObj.removeUserdata(M.SHARED_DIR, fileName)
	end)
	local ok, err = pcall(function()
		appObj.saveUserdata(M.SHARED_DIR, fileName, tbl)
	end)
	if not ok then
		local msg = "saveUserdata failed in " .. M.SHARED_DIR .. " (" .. tostring(err) .. ")"
		if not saveErrorLogged[fileName] then
			saveErrorLogged[fileName] = true
			M.log(fileName .. ".lua not saved: " .. tostring(err))
		end
		return false, msg
	end
	saveErrorLogged[fileName] = nil
	return true, {
		directory = M.SHARED_DIR,
		fileName = fileName,
		pathHint = (function()
			local dir = dirPath(appObj, M.SHARED_DIR)
			return dir .. sep(dir) .. fileName .. ".lua"
		end)(),
	}
end

--- Read <userdata>/towns_industries/hqminimap_<fileBase>.lua fresh from disk.
--- @return table or nil
function M.loadTable(fileBase)
	local appObj = M.resolveApp()
	if appObj == nil then
		return nil
	end
	local ok, tbl = pcall(function()
		return appObj.loadUserdata(M.SHARED_DIR, M.FILE_PREFIX .. fileBase)
	end)
	if ok and type(tbl) == "table" then
		return tbl
	end
	return nil
end

--- Names in <userdata>/towns_industries from the folder listing (app.getAllUserdata, app.d.tl): nothing is
--- read, so the game logs nothing for a missing file. NOT VERIFIED IN GAME: the form of the names (with or
--- without ".lua", with a path) and the cost are unknown; hqminimap_live_export.lua judges the first
--- listing on its own and logs it once. Only used when its PROBE_LISTING is on.
--- @return table of names, or nil and the reason
function M.listNames()
	local appObj = M.resolveApp()
	if appObj == nil then
		return nil, "app unavailable"
	end
	local ok, names = pcall(function()
		return appObj.getAllUserdata(M.SHARED_DIR)
	end)
	if not ok then
		return nil, tostring(names)
	end
	if type(names) ~= "table" then
		return nil, "a " .. type(names)
	end
	return names
end

--- The userdata folder the game uses (logged at start: tells which game folder the app must read).
function M.userdataFolder()
	local appObj = M.resolveApp()
	if appObj == nil then
		return nil
	end
	local ok, base = pcall(function()
		return appObj.getUserDataFolder()
	end)
	return ok and type(base) == "string" and base or nil
end

function M.log(msg)
	print("[hqminimap] " .. tostring(msg))
end

return M
