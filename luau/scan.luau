--!strict
-- Walks the DataModel for asset references. The assetman CLI runs this through
-- Studio MCP and appends `return main(<input>)`.

const HttpService = game:GetService("HttpService")
const ReflectionService = game:GetService("ReflectionService")
const ScriptEditorService = game:GetService("ScriptEditorService")
const AssetService = game:GetService("AssetService")
const InsertService = game:GetService("InsertService")

const BATCH_SIZE = 500
-- Services saved with the place. Plugin and core GUIs are never touched.
const PLACE_SERVICES = {
	"Workspace",
	"Lighting",
	"MaterialService",
	"ReplicatedFirst",
	"ReplicatedStorage",
	"ServerScriptService",
	"ServerStorage",
	"StarterGui",
	"StarterPack",
	"StarterPlayer",
	"SoundService",
	"Teams",
	"TextChatService",
}
const ASSETMAN_PREFIX = "rbxasset://assetman/"
const BUILTIN_PREFIX = "rbxasset://"

const LOAD_ATTEMPTS = 5
const LOAD_RETRY_SECONDS = 2

type Input = {
	mode: "rewrite" | "scan" | "findUsed" | "findMeshIds" | "findPixelated",
	-- Old value -> new value (rewrite and findPixelated modes).
	rewrites: { [string]: string }?,
	-- Values assetman already manages (scan mode).
	known: { [string]: boolean }?,
	-- Values to look for (findUsed mode).
	values: { [string]: boolean }?,
	-- Uploaded Model to look inside (findMeshIds mode).
	modelId: number?,
}

-- ReflectionService reports some of these as script-read-only, but MCP can write them.
type AssetProperty = {
	name: string,
	isContent: boolean,
	isMesh: boolean,
}

type Problem = { path: string, property: string, value: string, reason: string }

-- Studio bug: local textures don't render on these (hidden TexturePack blocks them).
const PBR_CLASSES = { "SurfaceAppearance", "MaterialVariant" }

-- Studio bug: local textures don't render on Pixelated SurfaceAppearances. While their maps are
-- local, they use Default with upscaled `.pixelated.png` copies, tagged so Pixelated comes back
-- once the maps are uploaded.
const PIXELATED_ATTRIBUTE = "assetmanPixelated"
const PIXELATED_SUFFIX = ".pixelated.png"
const PNG_SUFFIX = ".png"

const assetPropertiesByClass: { [string]: { AssetProperty } } = {}

--[=[
	Returns the asset-typed properties of a class, using ReflectionService.
]=]
local function getAssetProperties(className: string): { AssetProperty }
	const cached = assetPropertiesByClass[className]
	if cached then return cached end

	const properties: { AssetProperty } = {}
	-- Returns nil (or errors) for some internal classes.
	const ok, classProperties = pcall(ReflectionService.GetPropertiesOfClass, ReflectionService, className)
	for _, property in (ok and classProperties) or {} do
		if property.ContentType == nil then continue end
		table.insert(properties, {
			name = property.Name,
			isContent = property.Type.ScriptType == "Content",
			isMesh = property.ContentType == Enum.AssetType.Mesh,
		})
	end

	assetPropertiesByClass[className] = properties
	return properties
end

local function readValue(instance: Instance, property: AssetProperty): string?
	const ok, value = pcall(function()
		return (instance :: any)[property.name]
	end)
	if not ok or value == nil then return nil end
	if property.isContent then return (value :: Content).Uri end
	return value :: string
end

local function writeValue(instance: Instance, property: AssetProperty, newValue: string)
	if property.isContent then
		(instance :: any)[property.name] = Content.fromUri(newValue)
	else
		(instance :: any)[property.name] = newValue
	end
end

--[=[
	Swaps the part's mesh, keeping its scale relative to the mesh's native size
	so proportion changes in the source file show up.
]=]
local function applyMesh(part: MeshPart, uri: string)
	const scale = part.Size / part.MeshSize
	const temporaryPart = AssetService:CreateMeshPartAsync(Content.fromUri(uri))
	part:ApplyMesh(temporaryPart)
	part.Size = temporaryPart.MeshSize * scale
	temporaryPart:Destroy()
end

--[=[
	Replaces whole occurrences of `oldValue` in `source`. A match followed by a
	letter or digit is skipped, so `rbxassetid://12` never matches inside `rbxassetid://123`.
]=]
local function replaceExact(source: string, oldValue: string, newValue: string): (string, number)
	const parts: { string } = {}
	local searchFrom = 1
	local count = 0

	while true do
		const matchStart, matchEnd = string.find(source, oldValue, searchFrom, true)
		if not matchStart then break end

		const nextChar = string.sub(source, matchEnd + 1, matchEnd + 1)
		if string.match(nextChar, "%w") then
			table.insert(parts, string.sub(source, searchFrom, matchEnd))
		else
			table.insert(parts, string.sub(source, searchFrom, matchStart - 1))
			table.insert(parts, newValue)
			count += 1
		end
		searchFrom = matchEnd + 1
	end

	table.insert(parts, string.sub(source, searchFrom))
	return table.concat(parts), count
end

local function setSource(script: LuaSourceContainer, newSource: string)
	const ok = pcall(function()
		ScriptEditorService:UpdateSourceAsync(script, function()
			return newSource
		end)
	end)
	if not ok then (script :: any).Source = newSource end
end

local function forEachInstance(callback: (Instance) -> ())
	local processed = 0
	for _, serviceName in PLACE_SERVICES do
		const service = game:FindService(serviceName)
		if not service then continue end
		for _, instance in service:GetDescendants() do
			callback(instance)
			processed += 1
			if processed % BATCH_SIZE == 0 then task.wait() end
		end
	end
end

local function isLocal(value: string): boolean
	return string.sub(value, 1, #ASSETMAN_PREFIX) == ASSETMAN_PREFIX
end

local function isPbrInstance(instance: Instance): boolean
	for _, className in PBR_CLASSES do
		if instance:IsA(className) then return true end
	end
	return false
end

local function endsWith(value: string, suffix: string): boolean
	return string.sub(value, -#suffix) == suffix
end

--[=[
	Maps an upscaled `.pixelated.png` copy back to the local copy it was made from.
]=]
local function toCanonical(value: string): string
	if isLocal(value) and endsWith(value, PIXELATED_SUFFIX) then
		return string.sub(value, 1, -#PIXELATED_SUFFIX - 1) .. PNG_SUFFIX
	end
	return value
end

local function wantsPixelated(instance: Instance): boolean
	if not instance:IsA("SurfaceAppearance") then return false end
	if instance:GetAttribute(PIXELATED_ATTRIBUTE) == true then return true end
	const ok, mode = pcall(function()
		return (instance :: any).ResampleMode :: EnumItem
	end)
	return ok and mode.Name == "Pixelated"
end

--[=[
	The value a property should end up with: its current value after `rewrites`,
	pointing at the upscaled copy when the instance wants Pixelated and the value is local.
]=]
local function targetValue(value: string, rewrites: { [string]: string }, isPixelated: boolean): string
	const canonical = toCanonical(value)
	const target = rewrites[canonical] or canonical
	if isPixelated and isLocal(target) and endsWith(target, PNG_SUFFIX) then
		return string.sub(target, 1, -#PNG_SUFFIX - 1) .. PIXELATED_SUFFIX
	end
	return target
end

--[=[
	Switches a Pixelated SurfaceAppearance to Default while it uses local maps,
	and back to Pixelated once none are local.
]=]
local function applyPixelatedMode(surfaceAppearance: Instance, hasLocalMaps: boolean)
	pcall(function()
		if hasLocalMaps then
			surfaceAppearance:SetAttribute(PIXELATED_ATTRIBUTE, true);
			(surfaceAppearance :: SurfaceAppearance).ResampleMode = Enum.ResamplerMode.Default
		elseif surfaceAppearance:GetAttribute(PIXELATED_ATTRIBUTE) == true then
			(surfaceAppearance :: SurfaceAppearance).ResampleMode = Enum.ResamplerMode.Pixelated
			surfaceAppearance:SetAttribute(PIXELATED_ATTRIBUTE, nil)
		end
	end)
end

--[=[
	Local copies (as their current values) used by SurfaceAppearances that want Pixelated,
	so the CLI can write their upscaled copies before `rewrite` points at them.
]=]
local function findPixelated(rewrites: { [string]: string }): { values: { string } }
	const found: { [string]: boolean } = {}
	forEachInstance(function(instance)
		if not wantsPixelated(instance) then return end
		for _, property in getAssetProperties(instance.ClassName) do
			const value = readValue(instance, property)
			const target = value and targetValue(value, rewrites, false)
			if target and isLocal(target) then found[target] = true end
		end
	end)

	const values: { string } = {}
	for value in found do
		table.insert(values, value)
	end
	return { values = values }
end

local function rewrite(rewrites: { [string]: string })
	local changed = 0
	local scriptsChanged = 0
	const problems: { Problem } = {}
	const pbrLocalPaths: { [string]: boolean } = {}

	forEachInstance(function(instance)
		const isPbr = isPbrInstance(instance)
		const isPixelated = wantsPixelated(instance)
		local hasLocalMaps = false

		for _, property in getAssetProperties(instance.ClassName) do
			const value = readValue(instance, property)
			const finalValue = value and targetValue(value, rewrites, isPixelated)
			if finalValue and isLocal(finalValue) then
				hasLocalMaps = true
				if isPbr then pbrLocalPaths[instance:GetFullName()] = true end
			end

			if not value or not finalValue or finalValue == value then continue end

			local ok, err = pcall(writeValue, instance, property, finalValue)
			if not ok and property.isMesh and instance:IsA("MeshPart") then
				ok, err = pcall(applyMesh, instance, finalValue)
			end

			if ok then
				changed += 1
			else
				table.insert(problems, {
					path = instance:GetFullName(),
					property = property.name,
					value = value,
					reason = tostring(err),
				})
			end
		end

		if isPixelated then applyPixelatedMode(instance, hasLocalMaps) end

		if instance:IsA("LuaSourceContainer") then
			const ok, source = pcall(function()
				return (instance :: any).Source :: string
			end)
			if not ok then return end

			local newSource = source
			local replacements = 0
			for oldValue, newValue in rewrites do
				local count
				newSource, count = replaceExact(newSource, oldValue, newValue)
				replacements += count
			end

			if replacements > 0 then
				setSource(instance, newSource)
				scriptsChanged += 1
				changed += replacements
			end
		end
	end)

	const pbrLocal: { string } = {}
	for path in pbrLocalPaths do
		table.insert(pbrLocal, path)
	end

	return { changed = changed, scriptsChanged = scriptsChanged, problems = problems, pbrLocal = pbrLocal }
end

local function isUserAsset(value: string): boolean
	if value == "" then return false end
	const isBuiltin = string.sub(value, 1, #BUILTIN_PREFIX) == BUILTIN_PREFIX
		and string.sub(value, 1, #ASSETMAN_PREFIX) ~= ASSETMAN_PREFIX
	return not isBuiltin
end

--[=[
	Collects asset references that aren't in `known`, with the instances using them.
	When `only` is given, references to other values are ignored.
]=]
local function scan(known: { [string]: boolean }, only: { [string]: boolean }?)
	const unmanaged: { [string]: { string } } = {}

	local function record(rawValue: string, path: string)
		const value = toCanonical(rawValue)
		if known[value] or not isUserAsset(value) or (only and not only[value]) then return end
		const paths = unmanaged[value] or {}
		unmanaged[value] = paths
		if not table.find(paths, path) then table.insert(paths, path) end
	end

	forEachInstance(function(instance)
		-- Legacy and Content properties alias the same value (Image / ImageContent).
		const seenValues: { [string]: boolean } = {}
		for _, property in getAssetProperties(instance.ClassName) do
			const value = readValue(instance, property)
			if value and not seenValues[value] then
				seenValues[value] = true
				record(value, instance:GetFullName() .. "." .. property.name)
			end
		end

		if instance:IsA("LuaSourceContainer") then
			const ok, source = pcall(function()
				return (instance :: any).Source :: string
			end)
			if not ok then return end
			for value in string.gmatch(source, "rbxassetid://%d+") do
				record(value, instance:GetFullName())
			end
			for value in string.gmatch(source, "rbxasset://[%w_%-%./]+") do
				record(value, instance:GetFullName())
			end
		end
	end)

	return { unmanaged = unmanaged }
end

--[=[
	Loads an uploaded Model and returns the mesh IDs of the MeshParts inside it.
	Retries while Roblox is still processing a fresh upload.
]=]
local function findMeshIds(modelId: number): { meshIds: { string } }
	local model: Model? = nil
	for attempt = 1, LOAD_ATTEMPTS do
		const ok, result = pcall(InsertService.LoadAsset, InsertService, modelId)
		if ok then
			model = result
			break
		elseif attempt == LOAD_ATTEMPTS then
			error(result)
		end
		task.wait(attempt * LOAD_RETRY_SECONDS)
	end

	const meshIds: { string } = {}
	for _, descendant in (model :: Model):GetDescendants() do
		if descendant:IsA("MeshPart") then table.insert(meshIds, descendant.MeshId) end
	end
	(model :: Model):Destroy()
	return { meshIds = meshIds }
end

local function main(input: Input): string
	if input.mode == "rewrite" then
		return HttpService:JSONEncode(rewrite(input.rewrites or {}))
	elseif input.mode == "findUsed" then
		const used: { string } = {}
		for value in scan({}, input.values or {}).unmanaged do
			table.insert(used, value)
		end
		return HttpService:JSONEncode({ used = used })
	elseif input.mode == "findPixelated" then
		return HttpService:JSONEncode(findPixelated(input.rewrites or {}))
	elseif input.mode == "findMeshIds" then
		return HttpService:JSONEncode(findMeshIds(input.modelId :: number))
	end
	return HttpService:JSONEncode(scan(input.known or {}))
end
