#!/usr/bin/env python3
"""Offline simulation of the live-data export (mod/content/gui/hqminimap_live_export.lua) with a stubbed
TF3 API: request cadences, the five data files, the teleport command and live_status.

  pip install lupa
  python tools/sim_live.py
"""
from __future__ import annotations

from pathlib import Path

from lupa import lua54 as L

MOD = Path(__file__).resolve().parents[1] / "mod" / "content"


def make_runtime(probe: bool = False):
    """A fresh Lua runtime with the stubbed game, and the live export module loaded in it.
    probe: the module's folder-listing probe (PROBE_LISTING) switched on (the checks of the plain delays run
    with it off; the module ships with it on)."""
    rt = L.LuaRuntime()
    rt.globals().MODDIR = str(MOD).replace("\\", "/")
    rt.globals().PROBE = probe
    rt.execute(r'''
T = 1000
SAVED, WRITES, FOCUS = {}, {}, nil
REQUEST = nil
-- Reads of the request file (the game logs an error for each one of a missing file) and the folder listing.
LOADS, LISTCALLS, LISTING = 0, 0, {}
-- The listing: "auto" (what this mod saved), "error", or a table of names; FORM = "plain" | "lua" | "path";
-- COSTLY: each listing takes 50 ms on the clock. APPTIME_OFF: the game has no api.util.getApplicationTime.
FORM, COSTLY, APPTIME_OFF = "plain", false, false
-- A missing file: the game logs the error and loadUserdata returns a table, not nil, taken here as an EMPTY one
-- (in-game test of 2026-12-20: with a nil test the 1.0.3 backoff never started, one read every 30 frames). MISSING = "nil" and
-- "junk" (a table with something else than a request in it) are the other possible shapes, kept to prove the
-- module copes with all of them: only a table with `enabled` is a request.
MISSING = "empty"
local io_open = io.open
local function file(p)
  local f = assert(io_open(MODDIR .. "/" .. p, "r")); local s = f:read("a"); f:close()
  if p == "gui/hqminimap_live_export.lua" then
    local n; s, n = s:gsub("local PROBE_LISTING = %a+", "local PROBE_LISTING = " .. tostring(PROBE)); assert(n == 1)
  end
  return s
end
-- The game's sandbox as the mod must assume it (HQ-063): no os, no package, no io.
os, package, io = nil, nil, nil
-- Game build 40423: a mod may only use these userdata folders, the others throw.
local ALLOWED = { towns_industries = true, heightmaps = true, mod_presets = true }
local function shared(d, n)
  if not ALLOWED[d] then error("The directory you trying to access is not available or invalid") end
  assert(n:sub(1, 10) == "hqminimap_", "shared file without the hqminimap_ prefix: " .. n)
  return n:sub(11)
end
app = {
  saveUserdata = function(d, n, t) n = shared(d, n); SAVED[n] = t; WRITES[n] = (WRITES[n] or 0) + 1 end,
  removeUserdata = function() end,
  loadUserdata = function(d, n)
    if shared(d, n) == "live_request" then
      LOADS = LOADS + 1
      if REQUEST == nil then
        if MISSING == "nil" then return nil elseif MISSING == "junk" then return { error = "No such file" } end
        return {}
      end
      return REQUEST
    end
  end,
  getAllUserdata = function(d)
    LISTCALLS = LISTCALLS + 1
    if COSTLY then T = T + 0.05 end
    if LISTING == "error" then error("listing refused") end
    if LISTING == "auto" then
      -- What the game would list: the files this mod saved (and the request), named in FORM.
      local function form(n)
        if FORM == "lua" then return n .. ".lua" elseif FORM == "path" then return "C:/UD/towns_industries/" .. n .. ".lua" end
        return n
      end
      local out = { "mod_preset_of_someone_else" }
      for n in pairs(SAVED) do out[#out + 1] = form("hqminimap_" .. n) end
      if REQUEST ~= nil then out[#out + 1] = form("hqminimap_live_request") end
      return out
    end
    return LISTING
  end,
  getUserDataFolder = function() return "C:/UD" end,
}
local CT = setmetatable({}, { __index = function(_, k) return k end })
-- Native vector stub (0-based :at, like the engine's).
local function vec(t) return { size = function() return #t end, at = function(_, i) return t[i + 1] end } end
function logbook(logs)
  return { name2log_native = { find = function(_, n) return logs[n] end } }
end
function log(times, values) return { times_native = vec(times), values_native = vec(values) } end
comps = {
  [101] = { TOWN = { initialLandUseCapacities = { 100, 50, 10 } } },
  [301] = { STATION_GROUP = { stations = { 311, 312 } }, NAME = { name = "Gare A" } },
  [311] = { BOUNDING_VOLUME = { bbox = { min = { x = 990, y = 1990 }, max = { x = 1010, y = 2010 } } },
            STATION = { terminals = { { vehicleNodeId = { entity = 3110, index = 0 } } } } },
  [312] = { STATION = { terminals = { { vehicleNodeId = { entity = 3120, index = 2 } } } } },
  -- Only reached by the pathfinding (no vehicle path goes through it).
  [708] = { BASE_EDGE = { position0 = { x = 500, y = 500 }, position1 = { x = 600, y = 500 },
                          tangent0 = { x = 100, y = 0 }, tangent1 = { x = 100, y = 0 } } },
  -- A street (2 lanes along, 1 against, between two sidewalks).
  [701] = { BASE_EDGE = { position0 = { x = 1000, y = 2000 }, position1 = { x = 1100, y = 2100 },
                          tangent0 = { x = 100, y = 100 }, tangent1 = { x = 100, y = 100 } },
            BASE_EDGE_STREET = { streetType = 7 } },
  [702] = {},
  [1001] = { TOWN_BUILDING = {}, BOUNDING_VOLUME = { bbox = { min = { x = 0, y = 0 }, max = { x = 10, y = 10 } } } },
  [1002] = { TOWN_BUILDING = {}, BOUNDING_VOLUME = { bbox = { min = { x = 60, y = 0 }, max = { x = 70, y = 10 } } } },
  [703] = { TRANSPORT_NETWORK = { edges = { { geometry = { type = "STRAIGHT", straight = { pos = { { x = 1100, y = 2100 }, { x = 1120, y = 2100 } } },
              length = 20 } } } } },
  [705] = {},
  -- A crossing: its turn lane must not be drawn.
  [707] = { BASE_NODE = {}, TRANSPORT_NETWORK = { edges = { { geometry = { type = "STRAIGHT",
              straight = { pos = { { x = 1100, y = 2100 }, { x = 1105, y = 2110 } } }, length = 11 } } } } },
  [706] = { BASE_EDGE = { position0 = { x = 2000, y = 2100 }, position1 = { x = 2100, y = 2100 },
                          tangent0 = { x = 100, y = 0 }, tangent1 = { x = 100, y = 0 } } },
  [704] = { BASE_EDGE = { position0 = { x = 1150, y = 2100 }, position1 = { x = 1300, y = 2100 },
                          tangent0 = { x = 100, y = 0 }, tangent1 = { x = 100, y = 0 } } },
  [502] = { NAME = { name = "Bac" }, LINE = { stops = { { stationGroup = 301, station = 0, terminal = 0 } } } },
  -- Same line, the other way along 701.
  [603] = { TRANSPORT_VEHICLE = { carrier = 1, line = 501 }, MOVE_PATH = { path = { edges = { { { entity = 701, index = 0 }, false } } } } },
  [602] = { TRANSPORT_VEHICLE = { carrier = 5, line = 502 },
            MOVE_PATH_AIRCRAFT = { path0 = { edges = {} }, path2 = { edges = {} },
              path1 = { { { type = "CUBIC_SPLINE", length = 500, cubicSpline = { pos = { { x = 0, y = 0 }, { x = 0, y = 500 } },
                tangent = { { x = 0, y = 500 }, { x = 0, y = 500 } } } }, true } } } },
  [201] = { INDUSTRY = { level = 2, stockList = 801 } },
  [801] = { STOCK_LIST = { stocks = { { type = "IN", cargoType = 1, capacity = 100 }, { type = "OUT", cargoType = 2, capacity = 50 } } } },
  [901] = { WAREHOUSE = { stockList = 802, construction = 902 } },
  [802] = { STOCK_LIST = { stocks = { { type = "STORE", cargoType = 2, capacity = 400 } } } },
  [902] = { NAME = { name = "Entrepot A" }, BOUNDING_VOLUME = { bbox = { min = { x = 0, y = 0 }, max = { x = 20, y = 40 } } } },
  [401] = { CONSTRUCTION = { transf = { 1000, 2000 }, fileName = "station/rail/cargo_station.con" } },
  [402] = { CONSTRUCTION = { transf = { 1100, 2100 }, fileName = "station/rail/cargo_station.con" } },
  [501] = { NAME = { name = "Ligne 1" }, COLOR = { color = { x = 0.1, y = 0.5, z = 1 } },
            LINE = { stops = { { stationGroup = 301, station = 0, terminal = 0 }, { stationGroup = 301, station = 1, terminal = 0 } } } },
  -- A rail line without vehicles: its mode comes from the line (vehicleInfo), its track from the pathfinding.
  [503] = { NAME = { name = "Ligne vide" }, LINE = { vehicleInfo = { transportModes = { TRAIN = true } },
            stops = { { stationGroup = 301, station = 0, terminal = 0 }, { stationGroup = 301, station = 1, terminal = 0 } } } },
  [601] = { NAME = { name = "Bus; 1" }, TRANSPORT_VEHICLE = { carrier = 1, line = 501, config = { capacities = { 40, 0, 10 } } },
            MOVE_PATH = { state = 2, dyn = { pathPos = { edgeIndex = 3 } }, path = { edges = { { { entity = 701, index = 0 }, true },
              { { entity = 707, index = 0 }, true }, { { entity = 702, index = 0 }, true },
              { { entity = 704, index = 0 }, true }, { { entity = 703, index = 0 }, true },
              { { entity = 705, index = 0 }, true }, { { entity = 706, index = 0 }, true } } } } },
}
api = {
  type = { ComponentType = CT, Vec2f = { new = function(x, y) return { x = x, y = y } end },
           Vec3f = { new = function(x, y, z) return { x = x, y = y, z = z } end },
           Mat4f = { getTransl = function(m) return { x = m[1], y = m[2], z = 0 } end },
           NodeId = { new = function(e, i) return { entity = e, index = i } end },
           enum = { Carrier = { ROAD = 0, RAIL = 1, TRAM = 2, OTHER = 3, AIR = 4, WATER = 5 },
                    TransportMode = { TRAIN = "TRAIN", ELECTRIC_TRAIN = "ELECTRIC_TRAIN", BUS = "BUS", TRUCK = "TRUCK", CAR = "CAR", TRAM = "TRAM", ELECTRIC_TRAM = "ELECTRIC_TRAM", TRAM_TRACK = "TRAM_TRACK", ELECTRIC_TRAM_TRACK = "ELECTRIC_TRAM_TRACK", SHIP = "SHIP" },
                    StockListType = { InputStock = "IN", OutputStock = "OUT", StorageStock = "STORE" } },
           -- No calcPos: the native helper cannot take the Lua tables getComponent returns.
           EdgeGeometry = { Type = { ARC = "ARC", STRAIGHT = "STRAIGHT", CUBIC_SPLINE = "CUBIC_SPLINE", CUBIC_OFFSET_SPLINE = "CUBIC_OFFSET_SPLINE" } } },
  -- The real clock (GUI thread): T, which advances one second per simulated second whatever the frame rate.
  util = { getApplicationTime = function() if APPTIME_OFF then error("no such clock") end return T end },
  res = { streetTypeRep = { get = function(id) return id == 7 and { laneConfigs = {
              { forward = true }, { forward = true }, { forward = true }, { forward = false }, { forward = false } } } or nil end },
          cargoTypeRep = { getPassengerCargoTypeId = function() return 0 end,
                           getAll = function() return { [0] = "PASSENGERS", [1] = "COAL", [2] = "GOODS" } end,
                           get = function(id) return { name = ({ [0] = "Passagers", [1] = "Charbon", [2] = "Marchandises" })[id] } end } },
  engine = {
    getComponent = function(e, ct) return comps[e] and comps[e][ct] or nil end,
    entityExists = function(e) return comps[e] ~= nil end,
    forEachEntityWithComponent = function(fn, ct)
      if ct == "STATION_GROUP" then fn(301) elseif ct == "WAREHOUSE" then fn(901)
      elseif ct == "TOWN_BUILDING" then fn(1001); fn(1002) end
    end,
    terrain = {
      makeMapFromGame = function(hm)
        if hm then HMAP_CALLS = (HMAP_CALLS or 0) + 1 end
        return {
        towns = { { existing = 101, name = "Ville", pos = { x = 10.4, y = 20.6 } } },
        industries = { { existing = 201, tag = "coal_mine", fileName = "::/industries/coal_mine/coal_mine.con", pos = { x = -5, y = 7 } } },
      } end,
      getHeightAt = function() return 12 end,
    },
    util = { getPlayer = function() return 1 end, vehicle = { getPosition = function(v) return { x = 1500.4, y = 2500.6, z = 3 } end },
             station = { isStationOfType = function(st, cargo) return cargo end },
             -- Leg 3110:0 → 3120:2 goes through edge 708 against its geometry (an EdgeIdDir-like
             -- object, .edgeId/.dir, not a pair); the way back is not found.
             pathfinding = { findPathNodeToNode = function(a, b, modes)
               LEGCALLS = (LEGCALLS or 0) + 1
               if a[1].entity == 3110 and b[1].entity == 3120 and b[1].index == 2 and modes[1] == "TRAIN" then
                 return { { edgeId = { entity = 708, index = 0 }, dir = false } }
               end
               return {}
             end },
             logbook = { getLogValuePerYear = function(e, n) return n == "itemsTransported" and 1234 or n == "itemsLoaded" and 50 or 70 end } },
    system = {
      lineSystem = { getLinesForPlayer = function() return { 501, 502, 503 } end, getLinesForStationGroup = function() return { 501 } end },
      simEntityAtTerminalSystem = { getLineStopSimEntitiesCount = function(l, k, c) return c == 0 and 3 or 2 end },
      transportVehicleSystem = { getLineVehicles = function(l) return l == 501 and { 601, 603 } or l == 502 and { 602 } or {} end },
      townBuildingSystem = { getLandUsePersonCapacities = function() return { 100, 50, 10 } end },
      simEntityAtVehicleSystem = { getVehicleSimEntitiesCountForCargoType = function(v, c) return c == 0 and 12 or 3 end },
      simEntityAtStockSystem = { getStockCount = function(sl, i) return sl == 801 and (i == 0 and 30 or 12) or 250 end },
      streetConnectorSystem = { getConstructionEntityForStation = function(st) return st == 311 and 401 or 402 end,
        getConstructionEntityForTownBuilding = function(b) return b + 1000 end,
        getConstructionEntityForIndustry = function(i) return i + 2000 end,
        getConstructionClosestTown = function(con) return con == 2001 and 101 or -1 end },
    },
  },
  gui = { camera = { getSize = function() return { x = 3440, y = 1440 } end, focusPosition = function(p, d) FOCUS = { x = p.x, y = p.y, z = p.z, d = d } end,
                     getCameraData = function() return { x = 1, y = 2 } end } },
}
REACT = { fireEvent = function(src, name, p) OPENED = { name = name, entity = p.entity, stack = p.stack } end }
_HQ_FILE = file
local _mods = {}
ug_require = function(p)
  if _mods[p] then return _mods[p] end
  local m = assert(load(file(p:gsub("^hqminimap::/", ""))))()
  _mods[p] = m
  return m
end
print = function() end
''')
    live = rt.eval('ug_require("hqminimap::/gui/hqminimap_live_export.lua")')
    return rt, live, rt.globals()


REQ = ('REQUEST = { enabled = true, intervals = { towns = 10, industries = 10, stations = 5, lines = 5, vehicles = 1, '
       'stats = 5, routes = 5, stocks = 5, townAreas = 5, history = 5 } }')


def runner(live, g):
    def run(seconds: int, fps: int = 30) -> None:
        for _ in range(seconds):
            for _ in range(fps):
                live.tick(g.REACT)
            g.T = g.T + 1
    return run


def check_request_backoff() -> None:
    """1.0.3: a missing request is not read in a loop (the game logs an error for each read of a missing file)."""
    # The app was never started: read at the first frame, then not before 30 s, then every 60 s.
    rt, live, g = make_runtime()
    run = runner(live, g)
    loads = lambda: int(g.LOADS)
    run(3)
    assert g.SAVED["live_towns"] is None, "disabled by default (no request)"
    assert g.SAVED["live_status"] is not None, "the status still tells the app the game runs"
    run(25)
    assert loads() == 1, loads()  # 28 s: the read of the first frame only (it was every second)
    run(5)
    assert loads() == 2, loads()  # 33 s: the second after 30 s
    run(55)
    assert loads() == 2, loads()  # 88 s: the next after 60 s more
    rt.execute(REQ)
    run(5)
    assert g.SAVED["live_towns"] is not None, "the request is read once the delay is over"
    before = loads()
    run(10)
    assert loads() - before == 10, loads() - before  # normal cadence back: one read per 30 frames
    # The file goes (or is being written): the request already read stays, the first failure is retried
    # at the normal cadence, the next ones back off (30 s, then 60 s).
    vehicles = int(g.WRITES["live_vehicles"])
    rt.execute("REQUEST = nil")
    before = loads()
    run(2)
    assert loads() - before == 2, loads() - before
    run(25)
    assert loads() - before == 2, loads() - before
    run(10)
    assert loads() - before == 3, loads() - before
    assert int(g.WRITES["live_vehicles"]) > vehicles + 30, "the request already read keeps the export going"
    rt.execute(REQ)
    run(60)
    before = loads()
    run(5)
    assert loads() - before == 5 and g.SAVED["live_status"].enabled, "back to the normal cadence"
    # The app closed: its last request says enabled = false, which the mod reads at the normal cadence.
    rt.execute('REQUEST.enabled = false')
    run(2)
    stopped = int(g.WRITES["live_vehicles"])
    run(10)
    assert int(g.WRITES["live_vehicles"]) == stopped and not g.SAVED["live_status"].enabled, "enabled = false stops the export"
    print("request backoff OK (reads: normal cadence, 30 s, 60 s, back to normal once read)")

    # The game giving nil, or a table with something else in it, for a missing file backs off the same way.
    for shape in ("nil", "junk"):
        rt, live, g = make_runtime()
        run = runner(live, g)
        rt.execute('MISSING = "%s"' % shape)
        run(28)
        assert int(g.LOADS) == 1, (shape, int(g.LOADS))
        run(5)
        assert int(g.LOADS) == 2, (shape, int(g.LOADS))
        rt.execute(REQ)
        run(60)
        assert g.SAVED["live_towns"] is not None, shape
    print("request backoff OK (missing file read as nil, or as a table without a request)")

    # The delays are in real seconds (api.util.getApplicationTime): the same at any frame rate.
    rt, live, g = make_runtime()
    run = runner(live, g)
    run(28, fps=144)
    assert int(g.LOADS) == 1, int(g.LOADS)
    run(5, fps=144)
    assert int(g.LOADS) == 2, int(g.LOADS)
    # Without that clock the frame seconds of now() count (fps 30 assumed): a faster game reads sooner.
    rt, live, g = make_runtime()
    run = runner(live, g)
    rt.execute("APPTIME_OFF = true")
    run(28)
    assert int(g.LOADS) == 1, int(g.LOADS)
    run(5)
    assert int(g.LOADS) == 2, int(g.LOADS)
    rt, live, g = make_runtime()
    run = runner(live, g)
    rt.execute("APPTIME_OFF = true")
    run(7, fps=144)
    assert int(g.LOADS) == 2, int(g.LOADS)
    print("request delays OK (real seconds at any frame rate, frame seconds without that clock)")

    # The folder listing probe (on in the module): after the read of the first frame nothing is read while
    # the listing does not name the request, but one forced read every PROBE_SAFETY_SEC (180 s).
    for form in ("plain", "lua", "path"):
        rt, live, g = make_runtime(probe=True)
        run = runner(live, g)
        rt.execute('LISTING = "auto"; FORM = "%s"' % form)
        run(170)
        assert int(g.LOADS) == 1 and int(g.LISTCALLS) >= 30, (form, int(g.LOADS), int(g.LISTCALLS))
        assert g.SAVED["live_status"] is not None
        run(15)
        assert int(g.LOADS) == 2, (form, "a read is still forced every 180 s", int(g.LOADS))
        rt.execute(REQ)
        run(7)
        assert g.SAVED["live_towns"] is not None, (form, "listed: read within PROBE_SEC")
        before, calls = int(g.LOADS), int(g.LISTCALLS)
        run(5)
        assert int(g.LOADS) - before == 5 and int(g.LISTCALLS) == calls, (form, "no listing while the request reads")
    # The request is there from the start: read at the first frame, no listing at all.
    rt, live, g = make_runtime(probe=True)
    run = runner(live, g)
    rt.execute('LISTING = "auto"; ' + REQ)
    run(30)
    assert g.SAVED["live_towns"] is not None and int(g.LISTCALLS) == 0
    # A listing that does not name the mod's own status file cannot be trusted: probe given up, the
    # delays of the plain backoff apply (a read of the listing at 5 s, then 60 s).
    for how in ("{}", '"error"', '"auto"; COSTLY = true'):
        rt, live, g = make_runtime(probe=True)
        run = runner(live, g)
        rt.execute("LISTING = " + how)
        run(12)
        assert int(g.LOADS) == 2 and int(g.LISTCALLS) == 1, (how, int(g.LOADS), int(g.LISTCALLS))
        run(50)
        assert int(g.LOADS) == 2 and int(g.LISTCALLS) == 1, (how, int(g.LOADS), int(g.LISTCALLS))
        rt.execute(REQ)
        run(12)
        assert g.SAVED["live_towns"] is not None, how
    # Listed but unreadable (the app writing it, a broken file): waits 30 s, not 5.
    rt, live, g = make_runtime(probe=True)
    run = runner(live, g)
    rt.execute('LISTING = { "hqminimap_live_status", "hqminimap_live_request" }')
    run(30)
    assert int(g.LOADS) == 2, int(g.LOADS)
    run(10)
    assert int(g.LOADS) == 3, int(g.LOADS)
    print("request probe OK (listing named in three forms, forced read, untrusted / failing / slow listing given up)")


def main() -> None:
    check_request_backoff()
    rt, live, g = make_runtime()
    run = runner(live, g)
    rt.execute('REQUEST = { enabled = true, intervals = { towns = 10, industries = 10, stations = 5, lines = 5, vehicles = 1, stats = 5, routes = 5, stocks = 5, townAreas = 5, history = 5 } }')
    rt.execute('comps[501].LOG_BOOK = logbook({ itemsTransported = log({ 1000, 2000, 3000 }, { 10, 25, 45 }) })')
    rt.execute('comps[301].LOG_BOOK = logbook({ itemsLoaded = log({ 1000 }, { 7 }) })')
    run(20)
    w = g.WRITES
    counts = {k: w[k] for k in ("live_towns", "live_industries", "live_stations", "live_lines", "live_vehicles", "live_status")}
    print("writes over 20 s:", counts)
    assert 2 <= counts["live_towns"] <= 3 and counts["live_vehicles"] >= 15 and counts["live_stations"] >= 3
    s = g.SAVED
    town = s["live_towns"].towns[1]
    st = s["live_stations"].stations[1]
    ln = s["live_lines"].lines[1]
    print("town:", town.name, town.x, town.y, town.size)
    print("station:", st.name, st.x, st.y, st.mode, st.cargo)
    print("line:", ln.name, ln.r, ln.g, ln.b, len(ln.stops), "carrier", ln.carrier)
    print("vehicles:", s["live_vehicles"].v, s["live_vehicles"].n)
    assert (town.x, town.y, town.size) == (10, 21, 160)
    # 311: bounding volume centre (1000, 2000); 312: construction transform (1100, 2100)
    assert (st.x, st.y, st.mode, st.cargo, st.passengers) == (1050, 2050, "rail", True, False), (st.x, st.y, st.mode)
    stats = s["live_stats"]
    sl, ss = stats.lines[1], stats.stations[1]
    print("stats line:", sl.transported, sl.waitP, sl.waitC, "station:", ss.id, ss.loaded, ss.unloaded, ss.waitP, ss.waitC)
    # Station 301 also serves the vehicle-less line 503 (its waiting count adds up).
    assert (sl.transported, sl.waitP, sl.waitC) == (1234, 6, 8) and (ss.loaded, ss.unloaded, ss.waitP) == (50, 70, 15)
    routes = s["live_routes"]
    print("routes:", routes.edges, "| line 501:", routes.lines[1].e, routes.lines[1].p, "| ship:", routes.lines[2].p)
    # Signed ids: 701 both ways (601 along it, 603 against it); 708 from the pathfinding, against it.
    assert routes.lines[1].e == "701,-701,704,706,-708", routes.lines[1].e
    # Street 701: its lanes along / against it follow its geometry; the rail edges have none.
    edge701 = [e for e in routes.edges.split(";") if e.startswith("701,")][0].split(",")
    assert edge701[-2:] == ["2", "1"] and len(edge701) == 11, edge701
    assert all(len(e.split(",")) == 9 for e in routes.edges.split(";") if not e.startswith("701,"))
    # 702 unreadable: bridged 701 end (1100, 2100) → 704 start (1150, 2100), 50 m; 703 is a lane;
    # 705 unreadable but the gap 703 end (1120) → 706 start (2000) is 880 m: left open, no diagonal.
    assert routes.lines[1].p == "1100,2100,1150,2100|1100,2100,1120,2100", routes.lines[1].p
    ship = routes.lines[2].p.split(",")
    assert ship[:2] == ["0", "0"] and ship[-2:] == ["0", "500"] and len(ship) == 2 * 11, ship
    st2 = s["live_status"]
    print("diag:", st2.routes.missing, st2.routes.bridges, st2.routes.lanes, st2.routes.free, "warn:", st2.jobs.routes.warn)
    assert st2.routes.bridges == 1 and st2.routes.bigGaps == 1 and st2.routes.lanes == 1 and st2.routes.free == 1 and st2.jobs.routes.warn
    lg = st2.routes.legs
    print("legs:", lg.computed, lg.cached, lg.failed, "calls", g.LEGCALLS)
    # The way back has no route: once for line 501, once for the vehicle-less line 503 (same stops).
    assert lg.failed == 2 and (lg.computed + lg.cached) >= 2
    empty = [l for l in s["live_lines"].lines.values() if l.id == 503][0]
    lm = st2.lineModes
    print("line 503:", empty.mode, empty.vehicles, "| routes:", routes.lines[3].e, "| modes from", lm.vehicles, lm.line, lm.none)
    assert empty.mode == "rail" and routes.lines[3].e == "-708" and (lm.vehicles, lm.line, lm.none) == (2, 1, 0)
    print("screen:", st2.screen.w, st2.screen.h)
    assert (st2.screen.w, st2.screen.h) == (3440, 1440)
    dirs = st2.routes.dirs
    print("dirs:", dirs.pair, dirs.field, dirs.none)
    assert dirs.field >= 1 and dirs.pair >= 1 and dirs.none == 0
    ps = st2.routes.pathStats
    print("nodes:", st2.routes.nodes, "pathStats:", ps.paths, ps.edgesAvg, ps.edgesMax, ps.edgeIndexAvg, dict(ps.states))
    assert st2.routes.nodes == 1 and ps.edgesMax == 7 and ps.edgeIndexAvg == 3
    print("samples:", list(st2.routes.samples.values()))
    stocks = s["live_stocks"]
    si, sw = stocks.industries[1], stocks.warehouses[1]
    print("stocks:", si.id, [(x.kind, x.cargo, x.n, x.cap) for x in si.s.values()], sw.name, sw.x, sw.y, sw.s[1].n)
    assert [(x.kind, x.n) for x in si.s.values()] == [("in", 30), ("out", 12)] and (sw.name, sw.x, sw.y, sw.s[1].n) == ("Entrepot A", 10, 20, 250)
    assert w["live_routes"] == 1, "unchanged routes are not rewritten"
    assert s["live_status"].jobs.stations.warn is None
    # 601: passengers 12 / 40, cargo 3 / 10; 602 has no config: unknown
    assert s["live_vehicles"].v.startswith("601,501,1500,2501,12,40,3,10,Bus  1;603,501,1500,2501,-1,-1,-1,-1,;602,502,1500,2501,-1,-1,-1,-1,"), s["live_vehicles"].v
    ta = s["live_townAreas"].towns[1]
    print("town area:", ta.id, ta.cells, ta.pop)
    assert (ta.id, ta.cells, ta.pop) == (101, "0,0;3,0", 160)
    hist = s["live_history"]
    print("history:", hist.lines[1].tr, hist.stations[1].ld, "|", hist.stations[1].ul, "| diag", s["live_status"].history.n)
    assert hist.lines[1].tr == "1000,10;2000,25;3000,45" and hist.stations[1].ld == "1000,7" and hist.stations[1].ul == ""
    assert s["live_status"].format == 10 and s["live_status"].frame > 0
    rt.execute('REQUEST.cmd = { seq = 1, action = "teleport", x = 300, y = -400, dist = 900 }')
    run(2)
    f = g.FOCUS
    status = s["live_status"]
    print("teleport:", f.x, f.y, f.z, f.d, "status seq", status.lastCmdSeq, "ok", status.cmd.ok)
    assert (f.x, f.y, f.z, f.d) == (300, -400, 12, 900) and status.lastCmdSeq == 1 and status.cmd.ok
    g.FOCUS = None
    run(2)
    assert g.FOCUS is None, "a command runs once"
    # A mod that starts (save or mod reloaded) with a command already in the request never runs it.
    rt.execute('_HQ_SAVED_LIVE = ug_require("hqminimap::/gui/hqminimap_live_export.lua")')
    rt.execute('REQUEST.cmd = { seq = 50, action = "teleport", x = 1, y = 1, dist = 900 }')
    fresh = rt.eval('(function() local f = assert(load(_HQ_FILE("gui/hqminimap_live_export.lua")))(); return f end)()')
    for _ in range(40):
        fresh.tick(g.REACT)
    status = s["live_status"]
    print("baseline:", status.cmd.seq, status.cmd.error, "focus", g.FOCUS)
    assert g.FOCUS is None and status.cmd.seq == 50 and status.cmd.error == "baseline"
    rt.execute('REQUEST.cmd = { seq = 51, action = "teleport", x = 2, y = 2, dist = 900 }')
    for _ in range(40):
        fresh.tick(g.REACT)
    assert g.FOCUS is not None and g.FOCUS.x == 2, "the next command runs"
    g.FOCUS = None
    # Double-click on an object: camera + its in-game window (industry → construction, warehouse →
    # construction, vehicle → itself); open = false: camera only.
    for seq, kind, oid, want in ((2, "industries", 201, 2201), (3, "warehouses", 901, 902), (4, "vehicles", 601, 601)):
        g.OPENED = None
        rt.execute(f'REQUEST.cmd = {{ seq = {seq}, action = "focus", x = 10, y = 20, dist = 500, kind = "{kind}", id = {oid}, open = true }}')
        run(2)
        o = g.OPENED
        print("focus", kind, "->", o and o.name, o and o.entity, "ok", s["live_status"].cmd.ok)
        assert o and o.name == "selectEntity" and o.entity == want and s["live_status"].cmd.ok
    g.OPENED = None
    rt.execute('REQUEST.cmd = { seq = 5, action = "focus", x = 1, y = 2, kind = "lines", id = 501, open = false }')
    run(2)
    assert g.OPENED is None and g.FOCUS.x == 1 and s["live_status"].cmd.ok
    # Mode of a station no line serves yet, from its construction file ("airport" contains "port").
    for file, want in (("station/air/airport.con", "air"), ("station/water/harbor_small.con", "water"),
                       ("station/rail/modern.con", "rail"), ("station/street/tram_stop.con", "tram"),
                       ("station/street/bus_stop.con", "road"), ("station/transport_hub.con", "other"),
                       ("station/support_hub.con", "other"), ("station/report_office.con", "other"),
                       ("station/chair_stop.con", "other")):
        got = live.fileMode(file)
        assert got == want, (file, got, want)
    # Ship legs: the mean of the last 3 trips (ends within 150 m: same leg; a trip seen again counts once).
    def trip(x: int) -> None:
        rt.execute(f'comps[602].MOVE_PATH_AIRCRAFT.path1 = {{ {{ {{ type = "CUBIC_SPLINE", length = 500, cubicSpline = {{ '
                   f'pos = {{ {{ x = {x}, y = 0 }}, {{ x = {x}, y = 500 }} }}, tangent = {{ {{ x = 0, y = 500 }}, {{ x = 0, y = 500 }} }} }} }}, true }} }}')
        run(10)
    def ship_x() -> set[str]:
        pts = [p for p in g.SAVED["live_routes"].lines[2].p.split("|") if len(p.split(",")) > 4][0].split(",")
        return set(pts[0::2])
    trip(60)
    assert ship_x() == {"30"}, ship_x()  # (0 + 60) / 2
    trip(-60)
    trip(90)
    assert ship_x() == {"30"}, ship_x()  # the first trip (0) dropped: (60 − 60 + 90) / 3
    # The way back (500 → 0) is the same crossing, turned round: still one track, averaged.
    rt.execute('comps[602].MOVE_PATH_AIRCRAFT.path1 = { { { type = "CUBIC_SPLINE", length = 500, cubicSpline = { '
               'pos = { { x = 120, y = 500 }, { x = 120, y = 0 } }, tangent = { { x = 0, y = -500 }, { x = 0, y = -500 } } } }, true } }')
    run(10)
    polys = [p for p in g.SAVED["live_routes"].lines[2].p.split("|") if len(p.split(",")) > 4]
    assert len(polys) == 1, polys
    ys = polys[0].split(",")[1::2]
    assert ship_x() == {"50"} and ys[0] == "0" and ys[-1] == "500", (ship_x(), ys)  # (−60 + 90 + 120) / 3
    print("ship mean of 3 trips OK")
    hmap = int(g.HMAP_CALLS or 0)
    print("heightmap calls during live jobs:", hmap)
    assert hmap == 0, hmap
    before = int(g.WRITES["live_vehicles"])
    rt.execute('ug_require("hqminimap::/gui/hqminimap_lighting.lua").isOn = function() return true end')
    run(5)
    assert int(g.WRITES["live_vehicles"]) == before, (before, int(g.WRITES["live_vehicles"]))
    print("live jobs suspended while the scan lighting is on")
    print("OK")


if __name__ == "__main__":
    main()
