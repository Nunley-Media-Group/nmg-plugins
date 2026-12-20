@tool
class_name NmgVariantScene
extends Node3D
## Instances a split asset's scene for the running platform's variant.
##
## A scene that ships on every platform must not hard-link a Desktop/ or Mobile/ path: the export
## presets drop one of those folders, which would leave a dangling reference. This node holds the
## variant-free path instead (res://assets/<Category>/<Name>/<Name>.tscn) and, when it enters the
## tree, loads the variant NmgAssets picks (Mobile on "mobile" and "web" feature tags, Desktop
## otherwise) and adds it as its child. /design writes one of these for a region's terrain.
##
## Set async_load to true to defer runtime instancing until the variant's shared background load
## finishes (or the next frame's synchronous fallback under --headless). Multiple async nodes with
## the same scene_path, or nodes matching an in-flight or held NmgAssets preload, share a single
## load request and each receives its own unowned instance.
##
## In the editor it shows the Desktop variant as a synchronous preview regardless of async_load, so
## a designer composing the level sees the terrain. The preview child has no owner, so it is never
## saved into the scene.
##
## Scripts that need the loaded model should connect to instance_loaded or await it before this
## node is ready, or call get_instance() after loading. Both reflect the editor preview as well,
## so runtime-only handlers can guard with Engine.is_editor_hint().

## Emitted once after a variant instance is added as a child, including for the editor preview and
## async loads. Connect to this signal or await it before the node is ready to avoid depending on
## child order.
signal instance_loaded(node: Node)

const NmgAssetsScript: GDScript = preload("res://addons/nmg_game_dev/nmg_assets.gd")

## The variant-free scene path, for example res://assets/Terrain/Valley/Valley.tscn.
@export var scene_path: String = "":
	set(value):
		scene_path = value
		if Engine.is_editor_hint() and is_inside_tree():
			preview()

## When true, runtime _ready() returns without instancing and defers adding the child until the
## shared background load finishes (falling back to a synchronous load on the next frame under
## --headless). Editor previews always remain synchronous.
@export var async_load: bool = false

var _instance: Node = null
var _load_generation: int = 0


func _ready() -> void:
	if Engine.is_editor_hint():
		preview()
	elif async_load:
		_start_async_load(OS.has_feature("mobile") or OS.has_feature("web"))
	else:
		instance_variant(OS.has_feature("mobile") or OS.has_feature("web"))


## Return the variant path this node loads for an explicit choice of variant.
func variant_path(mobile: bool) -> String:
	return NmgAssetsScript.resolve_path_for(scene_path, mobile)


## Return the currently loaded variant instance, or null when none is loaded or it was freed.
func get_instance() -> Node:
	if _instance != null and is_instance_valid(_instance):
		return _instance
	return null


## Replace any previous instance with the Desktop variant, unowned so it is never saved. The
## editor calls this when the node enters the tree and whenever scene_path changes.
func preview() -> Node:
	_clear()
	if scene_path.is_empty():
		return null
	return instance_variant(false)


## Replace any previous instance with the variant scene as an unowned child and emit
## instance_loaded after adding it. Reuses any scene currently held by NmgAssets. Returns the
## child, or null with a warning when the variant scene does not exist or is not a PackedScene.
func instance_variant(mobile: bool) -> Node:
	_clear()
	var path: String = variant_path(mobile)
	var packed: PackedScene = NmgAssetsScript.get_held_variant(path)
	if packed == null:
		if not ResourceLoader.exists(path):
			push_warning("NmgVariantScene: %s does not exist; nothing was instanced." % path)
			return null
		packed = load(path) as PackedScene
		if packed == null:
			push_warning("NmgVariantScene: %s is not a scene; nothing was instanced." % path)
			return null
	return _attach_instance(packed)


func _start_async_load(mobile: bool) -> void:
	_clear()
	var path: String = variant_path(mobile)
	NmgAssetsScript.request_variant_async(path, self, _load_generation)


func _on_async_loaded(
	path: String,
	packed: PackedScene,
	failure_reason: String,
	token: int,
	should_warn: bool,
) -> bool:
	if token != _load_generation or not is_inside_tree():
		return false
	if packed == null:
		if should_warn:
			if failure_reason == "missing":
				push_warning("NmgVariantScene: %s does not exist; nothing was instanced." % path)
			elif failure_reason == "not_scene":
				push_warning("NmgVariantScene: %s is not a scene; nothing was instanced." % path)
			else:
				push_warning("NmgVariantScene: %s failed to load; nothing was instanced." % path)
			return true
		return false
	_attach_instance(packed)
	return false


func _attach_instance(packed: PackedScene) -> Node:
	var loaded: Node = packed.instantiate()
	_instance = loaded
	add_child(loaded)
	instance_loaded.emit(loaded)
	return loaded


func _clear() -> void:
	_load_generation += 1
	if _instance != null and is_instance_valid(_instance):
		remove_child(_instance)
		_instance.free()
	_instance = null
