-- Mod UI strings. The language follows the game (api.util.getLanguage), English otherwise.
-- `en` and `fr` are written by hand; the de / it / es / zh tables between the "generated" markers
-- are written by tools/i18n/import.mts (do not edit them: see tools/i18n/README.md). Every table
-- keeps the %s / %d placeholders of `en`, in the same order (checked by app/test/i18n.test.ts).

local M = {}

local STRINGS = {
	en = {
		export_button = "Export map",
		help = "1. Export map  >  2. HQminiMap app: “Prepare the scan”  >  3. Camera Tool: load hqminimap_scan, record",
		status_ready = "Ready",
		status_exporting = "Exporting the map…",
		status_exported = "Map exported: in the HQminiMap app, choose a quality and \"Prepare the scan\"",
		status_export_error = "Export error: %s",
		status_module_missing = "Error: module %s not found (reload the mod)",
	},
	fr = {
		export_button = "Exporter la carte",
		help = "1. Exporter la carte  >  2. App HQminiMap : « Préparer le scan »  >  3. Camera Tool : charger hqminimap_scan, enregistrer",
		status_ready = "Prêt",
		status_exporting = "Export de la carte…",
		status_exported = "Carte exportée : dans l'app HQminiMap, choisis une qualité et « Préparer le scan »",
		status_export_error = "Erreur export : %s",
		status_module_missing = "Erreur : module %s introuvable (recharger le mod)",
	},
	-- BEGIN generated de (tools/i18n/import.mts)
	de = {
		export_button = "Karte exportieren",
		help = "1. Karte exportieren > 2. HQminiMap-App: \"Scan vorbereiten\" > 3. Kameratool: hqminimap_scan laden, aufnehmen",
		status_ready = "Bereit",
		status_exporting = "Die Karte wird exportiert…",
		status_exported = "Karte exportiert: In der HQminiMap-App wähle eine Qualität und klicke auf \"Scan vorbereiten\"",
		status_export_error = "Exportfehler: %s",
		status_module_missing = "Fehler: Modul %s nicht gefunden (Mod neu laden)",
	},
	-- END generated de
	-- BEGIN generated it (tools/i18n/import.mts)
	it = {
		export_button = "Esporta mappa",
		help = "1. Esporta la mappa > 2. App HQminiMap: \"Prepara la scansione\" > 3. Strumento fotocamera: carica hqminimap_scan, registra",
		status_ready = "Pronto",
		status_exporting = "Esportazione della mappa…",
		status_exported = "Mappa esportata: nell'app HQminiMap, scegli una qualità e clicca su \"Prepara la scansione\"",
		status_export_error = "Errore durante l'esportazione: %s",
		status_module_missing = "Errore: il modulo %s non è stato trovato (ricarica la mod)",
	},
	-- END generated it
	-- BEGIN generated es (tools/i18n/import.mts)
	es = {
		export_button = "Exportar mapa",
		help = "1. Exportar el mapa > 2. Aplicación HQminiMap: \"Preparar el escaneo\" > 3. Herramienta de cámara: cargar hqminimap_scan, grabar",
		status_ready = "Listo",
		status_exporting = "Exportando el mapa…",
		status_exported = "Mapa exportado: en la aplicación HQminiMap, elige una calidad y haz clic en \"Preparar el escaneo\"",
		status_export_error = "Error al exportar: %s",
		status_module_missing = "Error: el módulo %s no se encuentra (recarga el mod)",
	},
	-- END generated es
	-- BEGIN generated zh (tools/i18n/import.mts)
	zh = {
		export_button = "导出地图",
		help = "1. 导出地图 > 2. HQminiMap 应用：“准备扫描” > 3. 摄像头工具：加载 hqminimap_scan，开始录制",
		status_ready = "已就绪",
		status_exporting = "正在导出地图…",
		status_exported = "地图已导出：在 HQminiMap 应用中，选择质量并点击“准备扫描”",
		status_export_error = "导出错误：%s",
		status_module_missing = "错误：找不到模组 %s (请重新加载模组)",
	},
	-- END generated zh
}

local lang = nil

--- Two-letter language of the game ("fr", "en"…), from api.util.getLanguage(); logged once.
local function detect()
	local ok, info = pcall(function()
		return api.util.getLanguage()
	end)
	local code = nil
	if ok and type(info) == "table" then
		local parts = {}
		for k, v in pairs(info) do
			parts[#parts + 1] = tostring(k) .. "=" .. tostring(v)
		end
		print("[hqminimap] game language: " .. table.concat(parts, ", "))
		code = info.code or info.locale or info.language or info.name or info.id
	elseif ok and type(info) == "string" then
		code = info
	end
	code = type(code) == "string" and code:sub(1, 2):lower() or "en"
	return STRINGS[code] and code or "en"
end

function M.language()
	if lang == nil then
		lang = detect()
	end
	return lang
end

--- Translated string for key, formatted with string.format(...) when arguments are given.
function M.t(key, ...)
	local s = STRINGS[M.language()][key] or STRINGS.en[key] or key
	if select("#", ...) > 0 then
		local ok, out = pcall(string.format, s, ...)
		return ok and out or s
	end
	return s
end

return M
