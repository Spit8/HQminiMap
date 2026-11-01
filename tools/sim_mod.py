#!/usr/bin/env python3
"""Offline simulation of the HQminiMap mod (lupa): map export + scan lighting against a stubbed TF3 API.

The scan itself is recorded by the game's Camera Tool (HQ-053); the mod only freezes the capture
lighting on the app's command. Runs without os, package nor io (HQ-063). Checks: a lighting command
found when the mod starts is never run (baseline); "lighting on" sets no clouds,
the plan's time and day, the calendar stopped, and pauses the live jobs; "lighting off" restores the
player's lighting; a scan left on is restored by itself after 15 min; then the export.

  pip install lupa
  python tools/sim_mod.py [--lang fr|en|de|it|es|zh] [--fps N]
"""
from __future__ import annotations

import sys
from pathlib import Path

from lupa import lua54 as L

MOD = Path(__file__).resolve().parents[1] / "mod" / "content"


def main() -> None:
    lang = sys.argv[sys.argv.index("--lang") + 1] if "--lang" in sys.argv else "fr"
    # Game frame rate: the mod's waits must not depend on it (they are in seconds).
    fps = int(sys.argv[sys.argv.index("--fps") + 1]) if "--fps" in sys.argv else 60
    rt = L.LuaRuntime()
    rt.globals().LANG = lang
    rt.globals().MODDIR = str(MOD).replace("\\", "/")
    rt.execute(r'''
SIM = { saves = {}, logs = {}, cmds = {}, env = { atmosphere = { cloudCoverage = 0.4, timeOfDaySec = 50000, dayOfYear = 80 } } }
local function noop() end
local io_open = io.open
local function file(p) local f = assert(io_open(MODDIR .. "/" .. p, "r")); local s = f:read("a"); f:close(); return s end
local function deep(t) if type(t) ~= "table" then return t end local o = {} for k, v in pairs(t) do o[k] = deep(v) end return o end
api = {
  type = { Vec2f = { new = function(x, y) return { x = x, y = y } end },
           Vec5f = { new = function(...) return { ... } end },
           ComponentType = { GAME_TIME = 1, GAME_SCRIPT = 2, GAME_SPEED = 3 } },
  engine = {
    terrain = {
      getBoundingBox = function() return { min = { x = -1000, y = -500 }, max = { x = 1000, y = 500 } } end,
      getHeightAt = function(p) return 10 + 0.01 * p.x end,
      isOnWater = function(p) return p.x < -900 end,
      makeMapFromGame = function() return { numTilesX = 2, numTilesY = 1, waterLevel = 5, climateId = "::/climates/temperate/temperate.clima.lua", offsetZ = 0 } end,
    },
    util = { getWorld = function() return 1 end },
    getComponent = function(_, ct)
      if ct == 1 then return { timeOfDaySec = SIM.env.atmosphere.timeOfDaySec } end
      if ct == 3 then return { millisPerDay = 4000, speedup = 1 } end
      return { state = { timeOfDayMode = "Normal" } }
    end,
    system = { gameScriptSystem = { getEntityForGameScript = function() return 7 end } },
  },
  gui = {
    rendering = { getEnvironment = function() return deep(SIM.env) end, setEnvironment = function(e) SIM.env = deep(e) end },
    camera = {
      getCameraData = function() return { x = 1, y = 2, z = 3000, w = 0, q = 1 } end,
      getSize = function() return { x = 2560, y = 1081 } end,
    },
  },
  util = { getLanguage = function() return { code = LANG, name = "sim" } end },
  cmd = setmetatable({ sendCommand = function(c) SIM.cmds[#SIM.cmds + 1] = c end },
    { __index = function(_, k) return function(...) return { k, ... } end end }),
}
-- Game build 40423: a mod may only use these userdata folders, the others throw.
local ALLOWED = { towns_industries = true, heightmaps = true, mod_presets = true }
local function shared(d, n)
  if not ALLOWED[d] then error("The directory you trying to access is not available or invalid") end
  assert(n:sub(1, 10) == "hqminimap_", "shared file without the hqminimap_ prefix: " .. n)
  return n:sub(11)
end
app = {
  saveUserdata = function(dir, name, tbl) SIM.saves[shared(dir, name)] = tbl end,
  removeUserdata = noop,
  loadUserdata = function(dir, name)
    if shared(dir, name) == "live_request" then return REQUEST end
    return nil
  end,
  getUserDataFolder = function() return "C:/UD" end,
}
-- The game's sandbox as the mod must assume it: no os, no package, no io. SIM.wall (s) is the
-- simulation's own clock, advanced by the frame loop.
os, package, io = nil, nil, nil
print = function(s) SIM.logs[#SIM.logs + 1] = tostring(s) end
local cache = {}
ug_require = function(p)
  if cache[p] then return cache[p] end
  local r = assert(load(file(p:gsub("^hqminimap::/", ""))))()
  cache[p] = r
  return r
end
-- The game applies the time / clouds commands: mirror them into the environment.
local send = api.cmd.sendCommand
api.cmd.sendCommand = function(c)
  send(c)
  if type(c) == "table" and c[1] == "makeGameSetCloudCoverageCmd" then SIM.env.atmosphere.cloudCoverage = c[2] end
end
''')
    h = rt.eval('ug_require("hqminimap::/gui/hqminimap_gui.handlers.lua")')
    react = rt.eval("{ onStep = function(f) SIM.step = f end, onUnmount = function() end }")
    state = rt.eval("""function(v) local s = { v = v } function s:old() return self.v end
                       function s:set(x) self.v = x end return s end""")
    progress, status = state(0), state("Prêt")
    h.bindWindow(react, progress, status)
    sim = rt.eval("SIM")
    i18n = rt.eval('ug_require("hqminimap::/gui/hqminimap_i18n.lua")')
    assert i18n.language() == lang, f"mod language {i18n.language()} instead of {lang}"
    # The app's commands run in the mod button's pump, window open or not.
    h.buttonIcon(rt.eval("{ onStep = function(f) SIM.btnStep = f end }"))
    lighting = rt.eval('ug_require("hqminimap::/gui/hqminimap_lighting.lua")')

    def run(sec: float) -> None:
        end = (sim.wall or 0) + sec  # the mod re-reads the request every 30 frames
        while (sim.wall or 0) < end:
            sim.btnStep()
            sim.wall = (sim.wall or 0) + 1 / fps

    def send(cmd: str) -> None:
        rt.execute(f"REQUEST = {{ cmd = {cmd}, fps = {fps} }}")
        run(1.2)

    # A lighting command already in the request when the mod starts (left from before): never run.
    send('{ seq = 1, action = "lighting", on = true }')
    assert not lighting.isOn() and sim.saves["live_status"].cmd.error == "baseline", "a leftover lighting command ran"
    print("  leftover lighting command not run (baseline)")

    send('{ seq = 3, action = "lighting", on = true, timeSec = 36000, day = 171 }')
    ls = sim.saves["live_status"]
    atm = sim.env.atmosphere
    print(f"  lighting on: ok={ls.cmd.ok} clouds={atm.cloudCoverage} tod={atm.timeOfDaySec} day={atm.dayOfYear}")
    assert ls.cmd.seq == 3 and ls.cmd.ok and lighting.isOn()
    assert atm.cloudCoverage == 0 and atm.timeOfDaySec == 36000 and atm.dayOfYear == 171
    # Live jobs wait while the player records the scan.
    rt.execute('REQUEST.enabled = true; REQUEST.intervals = { towns = 1 }')
    sim.saves["live_towns"] = None
    run(3)
    assert sim.saves["live_towns"] is None, "live jobs ran during the scan"
    print("  live jobs suspended while the scan lighting is on")
    # The game's weather brings clouds back during the recording: the mod sets them to 0 again.
    sim.env.atmosphere.cloudCoverage = 0.6
    run(3)
    assert sim.env.atmosphere.cloudCoverage == 0, "clouds came back during the scan"
    print("  clouds set to 0 again while the scan lighting is on")

    send('{ seq = 4, action = "lighting", on = false }')
    atm = sim.env.atmosphere
    print(f"  lighting off: ok={sim.saves['live_status'].cmd.ok} clouds={atm.cloudCoverage} tod={atm.timeOfDaySec} day={atm.dayOfYear}")
    assert not lighting.isOn() and atm.cloudCoverage == 0.4 and atm.timeOfDaySec == 50000 and atm.dayOfYear == 80

    # A scan left on (app closed) is restored by itself after 15 min.
    send('{ seq = 5, action = "lighting", on = true, timeSec = 36000, day = 171 }')
    assert lighting.isOn()
    # Counted in frames at the rate the app measured: 15 min at 5 fps = 4500 frames.
    rt.execute("REQUEST.fps = 5")
    run(4600 / fps)
    print(f"  forgotten scan lighting restored: on={lighting.isOn()} clouds={sim.env.atmosphere.cloudCoverage}")
    assert not lighting.isOn() and sim.env.atmosphere.cloudCoverage == 0.4

    h.onExport()
    m = sim.saves["map"]
    hm = sim.saves["heightmap"]
    print(f"export: status='{status.old(status)}' map.bounds={m.bounds.width}x{m.bounds.height} cells={len(m.terrain.cells)} "
          f"heightmap n={hm.n} row1[1]={hm.rows[1][1]}")
    # Terrain fingerprint, at export and in the live status: the app checks the export against the game.
    fp = [m.fingerprint[i] for i in range(1, len(m.fingerprint) + 1)]
    live_fp = sim.saves["live_status"].terrain
    print(f"  fingerprint: export={fp} live={[live_fp[i] for i in range(1, len(live_fp) + 1)]}")
    assert len(fp) == 9 and [live_fp[i] for i in range(1, 10)] == fp
    print("OK")


if __name__ == "__main__":
    main()
