<img align="right" width="250" src="docs/assetman-logo.png" alt="Assetman logo" />

# assetman

To the rescue of your local assets!

Assetman is a command-line asset manager for Roblox inspired by [Asphalt](https://github.com/jackTabsCode/asphalt). It allows you to iterate on your local assets and upload them to Roblox with ease.

It is meant to be extremely minimal and never get in your way. To this end, it uses Studio's built-in MCP to perform Studio actions instead of requiring a separate plugin.

## Features

- Manages images, audio and meshes. See the [supported asset types](#supported-asset-types)
- Copies your assets into Studio's `content` folder, where your place uses them through `rbxasset://` paths, so you can iterate without uploading
- Uploads assets to Roblox through Open Cloud and gives your universe access to them
- Rewrites every reference to an asset's old values (instance properties and script strings in the open place) when the file changes or gets uploaded
- Converts FBX and glTF files into Roblox meshes locally
- Lists asset references in your place that it doesn't manage

## Installation

Assetman requires Node.js 22.18 or newer.

```bash
npm install
npm run build
npm link
```

Assetman talks to Roblox Studio through its built-in MCP server, so Studio needs to be open with MCP enabled whenever you run a command.

## Commands

### `assetman init`

Creates `assetman.json` and the assets folder. The creator, universe and place are filled in from the place open in Studio.

### `assetman sync`

Syncs every asset in your assets folder.

New and changed assets are copied into Studio's `content` folder, the lockfile is updated, and every reference to an old value in the open place is rewritten. Afterwards, assetman prints each changed asset's current value, like `rbxasset://assetman/sfx/door.3fa2c1d8.ogg`. Paste it into a property or a script string once, and assetman keeps it up to date from then on.

```bash
assetman sync
assetman sync -y # Applies without asking
```

To upload assets to Roblox, use `--upload`. It uploads every asset whose cloud copy is out of date, or only the files and folders you give it. References switch over to the uploaded ID right away, without waiting for moderation. Later syncs check the moderation result and warn you about rejected assets.

Assets the open place doesn't reference are skipped, so unused files never get uploaded (and moderated) by accident. If an asset is only used in another place, or you want to upload it before using it, pass `--include-unused`.

```bash
assetman sync --upload
assetman sync --upload assets/sfx assets/ui/logo.png
assetman sync --upload --include-unused
```

You can also perform a dry run to see which assets would be synced. This exits with a non-zero status code if anything is out of date, so you can use it for CI checks.

```bash
assetman sync --dry-run
```

### `assetman id <file>`

Prints the asset ID that the open place should use for a given file.

```bash
assetman id assets/sfx/door.ogg
```

### `assetman unmanaged`

Lists asset references in the open place that assetman doesn't manage, along with the instances that use them.

## Configuration

Assetman is configured with a project file called `assetman.json`. It is required for the program to run.

<details>
<summary>See an example</summary>

```json
{
  "assets": "assets",
  "creator": {
    "type": "user",
    "id": 208211337
  },
  "universeId": 9312087359,
  "placeId": 132762411481199,
  "studioFlags": true,
  "mesh": {
    "scale": 6.4
  }
}
```

</details>

### Format

- `assets`: string
  - The folder holding your source files, relative to `assetman.json`.
- `creator`: [Creator](#creator) (optional)
  - The Roblox creator to upload the assets under. Required for uploads.
- `universeId`: number (optional)
  - The universe that gets access to every upload. Without it, uploaded assets may not load in your game.
- `placeId`: number (optional)
  - The place assetman works on. When set, assetman refuses to run against any other place, even if it's the only one open.
- `apiKeyEnv`: string (optional)
  - The environment variable holding your API key. Defaults to `ASSETMAN_API_KEY`.
- `studioFlags`: boolean (optional)
  - Lets `sync` set the FFlag that makes local textures render on SurfaceAppearances and MaterialVariants. Defaults to `false`. Restart Studio after it changes.
- `fixLocalPbrTextures`: boolean (optional)
  - Rewrites local copies of PBR textures so Studio renders them right: RGB color maps get an opaque alpha channel, and normal maps (detected by their colors) get their X channel copied into alpha. Defaults to `false`, which keeps PNGs as they are. Uploads always use your original files.
- `mesh`: [Mesh](#mesh) (optional)
  - How meshes are converted for Studio.
- `ignore`: string[] (optional)
  - Globs for files to skip, relative to the assets folder. For example, `["**/*_old.*", "wip/**"]`.

#### Creator

- `type`: "user" or "group"
- `id`: number

#### Mesh

Overrides for mesh conversion.

- `scale`: number (optional)
  - Studs per glTF unit (meter). Defaults to `1`. Use `6.4` to match the Roblox Blender plugin. Doesn't apply to FBX files, which already use studs.
- `center`: boolean (optional)
  - Whether to center meshes on their bounds like Roblox's importer does. Defaults to `true`.

### Lockfile

Assetman writes every asset's state to `assetman.lock.json`, which you should commit to source control. It remembers each asset's upload and every value it has had, which is how old references get found and rewritten. Moved and renamed files are recognized by their content and keep their upload. Deleted files are only reported; their references are never cleared from your place.

## Authentication

Uploading requires an API key, which assetman reads from the `ASSETMAN_API_KEY` environment variable. You can also put it in a `.env` file next to `assetman.json`.

You can get one from the [Creator Dashboard](https://create.roblox.com/dashboard/credentials).

The following permissions are required:

- `asset:read`
- `asset:write`
- `asset-permissions:write`

Make sure that your API key is under the creator (user or group) that you've defined in `assetman.json`.

## Supported Asset Types

- Images (`.png`, `.jpg`, `.jpeg`)
  - Local copies of images used by SurfaceAppearances and MaterialVariants only render with `studioFlags` enabled.
  - Local SurfaceAppearances always look glossy, even with only a ColorMap. Roblox builds the roughness and metalness data for SurfaceAppearances on its servers, which only happens for uploaded textures. Locally, Studio falls back to a nearly mirror-like roughness and ignores your RoughnessMap and MetalnessMap. Upload the textures to see the real result.
  - Studio doesn't render local textures on SurfaceAppearances with `ResampleMode = Pixelated`. To work around it, `sync` switches those SurfaceAppearances to `Default`, points them at copies upscaled with nearest-neighbour (up to 1024 px), and tags them with an `assetmanPixelated` attribute. Once their textures are uploaded, `sync` restores `Pixelated` and removes the attribute. To opt one out, remove the attribute.
- Audio (`.mp3`, `.ogg`, `.wav`)
  - Studio can't play local `.flac` files, so they're not supported.
- Meshes (`.fbx`, `.glb`, `.gltf`)
  - Each file becomes a single MeshPart: every object in it is merged. When a mesh changes, parts keep their scale relative to it, so changes in proportion show up.
  - FBX files are uploaded as Models, the same way the Roblox Blender plugin does, and assetman reads the mesh ID back through Studio. Exporting with the plugin's settings gives an exact match, both locally and when uploaded.

> [!NOTE]
> `.gltf` and `.glb` files cannot be uploaded yet. They need a bit more work and testing which my workflows don't cover, as I mostly use FBX. If you want to help, please open a pull request.

### Considerations

- Studio creates a new `content` folder with every update, which removes your local copies. Run `assetman sync` to copy them back.

- `sync` deletes old local copies once no asset uses them. A place you haven't opened since a file changed may show that asset missing until you open it and sync.

- Scripts are only rewritten where they contain a full `"rbxassetid://…"` or `"rbxasset://…"` string. Bare asset IDs are left untouched.

## Attributions

Thank you to [Asphalt](https://github.com/jackTabsCode/asphalt), which this project is inspired by. FBX files are read with [three.js](https://threejs.org)'s `FBXLoader`, and glTF files with [glTF Transform](https://gltf-transform.dev).

# For the future

## Near future

Roblox [recently announced versioned assets](https://devforum.roblox.com/t/asset-versioning-is-coming-to-meshes-images-audio-and-video/4977769). Once this feature is live, assetman will be updated to adopt them.

## Far future

Roblox [announced at RDC](https://youtu.be/53dj7AG3foA?si=Za28qQOe06NDxpiG&t=1275) that they will be moving towards a new asset management system that allows for better and faster local iteration on assets. We still don't know how this feature will materialize, but depending on how it turns out, assetman may become obsolete. I've taken precautions in the hopes that assetman will be easy to transition from in the future.
