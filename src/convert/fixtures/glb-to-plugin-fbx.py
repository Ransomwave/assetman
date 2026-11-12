# Rebuilds teapot.fbx from teapot.glb with the Roblox Blender plugin's FBX export settings:
# blender --background --factory-startup --python glb-to-plugin-fbx.py -- teapot.glb teapot.fbx
import sys
import bpy

glb_path, fbx_path = sys.argv[sys.argv.index("--") + 1:]
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete()
bpy.ops.import_scene.gltf(filepath=glb_path)
for obj in bpy.context.scene.objects:
    obj.select_set(obj.type == "MESH")

# Settings from the Roblox Blender plugin's lib/export_fbx.py, with its default preferences.
bpy.ops.export_scene.fbx(
    filepath=fbx_path,
    global_scale=6.4,
    axis_forward="-Z",
    axis_up="Y",
    path_mode="COPY",
    embed_textures=True,
    add_leaf_bones=True,
    use_custom_props=True,
    bake_anim=True,
    use_selection=True,
    apply_scale_options="FBX_SCALE_UNITS",
)
