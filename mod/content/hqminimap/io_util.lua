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

local function sep()
	local ok, s = pcall(function()
		return package.config:sub(1, 1)
	end)
	if ok and type(s) == "string" and #s == 1 then
		return s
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
	return base .. sep() .. directory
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
		pathHint = dirPath(appObj, M.SHARED_DIR) .. sep() .. fileName .. ".lua",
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

function M.nowUnix()
	local ok, t = pcall(function()
		return os.time()
	end)
	if ok and type(t) == "number" then
		return t
	end
	return nil
end

function M.log(msg)
	print("[hqminimap] " .. tostring(msg))
end

return M
