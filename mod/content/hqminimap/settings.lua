-- Shared state between the GUI handlers and the window (progress bar, status line).

local M = {}

local progress = 0
-- nil = "ready" (translated by the window, which knows the language).
local status = nil

function M.setProgress(p)
	progress = math.max(0, math.min(1, tonumber(p) or 0))
end

function M.getProgress()
	return progress
end

function M.setStatus(s)
	status = s ~= nil and tostring(s) or nil
end

function M.getStatus()
	return status
end

return M
