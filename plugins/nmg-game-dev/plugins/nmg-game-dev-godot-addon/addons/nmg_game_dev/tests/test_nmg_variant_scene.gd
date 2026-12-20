extends "res://addons/nmg_game_dev/tests/nmg_test_case.gd"
## NmgVariantScene: the variant-neutral loader /design puts in a region for its terrain.
##
## Variant scenes are written under user:// for each test and removed afterwards, so the tests do
## not depend on what the host project's res://assets/ holds.

const VariantSceneScript: GDScript = preload("res://addons/nmg_game_dev/nmg_variant_scene.gd")
const VALLEY: String = "res://assets/Terrain/Valley/Valley.tscn"
const ROOT: String = "user://nmg_variant_scene_test"
const PROBE: String = ROOT + "/Probe/Probe.tscn"
const OTHER: String = ROOT + "/Other/Other.tscn"
const NOT_A_SCENE: String = ROOT + "/NotAScene/NotAScene.tres"


func _node(path: String) -> Node3D:
	var node: Node3D = VariantSceneScript.new()
	node.set("scene_path", path)
	return node


## Save a one-node scene named variant_name at the Desktop or Mobile variant of base_path.
func _write_variant(mobile: bool, variant_name: String, base_path: String = PROBE) -> void:
	var root: Node3D = Node3D.new()
	root.name = variant_name
	var packed: PackedScene = PackedScene.new()
	packed.pack(root)
	root.free()
	var path: String = _variant_path_for(mobile, base_path)
	DirAccess.make_dir_recursive_absolute(path.get_base_dir())
	check_eq(ResourceSaver.save(packed, path), OK, "save %s" % path)


func _write_non_scene(mobile: bool) -> void:
	var path: String = _variant_path_for(mobile, NOT_A_SCENE)
	DirAccess.make_dir_recursive_absolute(path.get_base_dir())
	var resource: Resource = Resource.new()
	check_eq(ResourceSaver.save(resource, path), OK, "save %s" % path)


func _variant_path_for(mobile: bool, base_path: String = PROBE) -> String:
	var variant: String = "Mobile" if mobile else "Desktop"
	return base_path.get_base_dir().path_join(variant).path_join(base_path.get_file())


func _remove_asset(base_path: String) -> void:
	for mobile: bool in [false, true]:
		var path: String = _variant_path_for(mobile, base_path)
		DirAccess.remove_absolute(path)
		DirAccess.remove_absolute(path.get_base_dir())
	DirAccess.remove_absolute(base_path.get_base_dir())


func _remove_variants() -> void:
	_remove_asset(PROBE)
	_remove_asset(OTHER)
	_remove_asset(NOT_A_SCENE)
	DirAccess.remove_absolute(ROOT)


func test_variant_path_routes_desktop_and_mobile() -> void:
	var node: Node3D = _node(VALLEY)
	check_eq(
		node.call("variant_path", false),
		"res://assets/Terrain/Valley/Desktop/Valley.tscn",
		"desktop"
	)
	check_eq(
		node.call("variant_path", true),
		"res://assets/Terrain/Valley/Mobile/Valley.tscn",
		"mobile"
	)
	node.free()


func test_a_missing_variant_instances_nothing_with_a_warning() -> void:
	_remove_variants()
	var node: Node3D = _node(PROBE)
	take_warnings()
	check_eq(node.call("instance_variant", true), null, "no child")
	check_eq(node.get_child_count(), 0, "child count")
	var warnings: PackedStringArray = take_warnings()
	check_eq(warnings.size(), 1, "warnings logged")
	if warnings.size() == 1:
		check(warnings[0].contains("NmgVariantScene:"), "warning text %s" % warnings[0])
	node.free()


func test_an_existing_variant_is_instanced_as_an_unowned_child() -> void:
	_write_variant(false, "DesktopProbe")
	_write_variant(true, "MobileProbe")
	for mobile: bool in [false, true]:
		var node: Node3D = _node(PROBE)
		var child: Node = node.call("instance_variant", mobile)
		check(child != null, "instanced (mobile=%s)" % mobile)
		check_eq(node.get_child_count(), 1, "child count (mobile=%s)" % mobile)
		if child != null:
			check_eq(String(child.name), "MobileProbe" if mobile else "DesktopProbe", "variant")
			check_eq(child.owner, null, "unowned, so never saved")
		node.free()
	_remove_variants()


func test_the_editor_preview_shows_the_desktop_variant_once() -> void:
	_write_variant(false, "DesktopProbe")
	var node: Node3D = _node(PROBE)
	node.call("preview")
	var child: Node = node.call("preview")
	check_eq(node.get_child_count(), 1, "a second preview replaces the first")
	if child != null:
		check_eq(String(child.name), "DesktopProbe", "preview variant")
		check_eq(child.owner, null, "the preview is never saved")
	node.set("scene_path", "")
	check_eq(node.call("preview"), null, "no preview without a scene_path")
	check_eq(node.get_child_count(), 0, "an empty scene_path clears the preview")
	node.free()
	_remove_variants()


func test_get_instance_is_null_before_load_and_after_free() -> void:
	_write_variant(false, "DesktopProbe")
	var node: Node3D = _node(PROBE)
	check_eq(node.call("get_instance"), null, "null before load")
	var child: Node = node.call("instance_variant", false)
	check_eq(node.call("get_instance"), child, "returns loaded instance")
	node.remove_child(child)
	child.free()
	check_eq(node.call("get_instance"), null, "null after instance is freed")
	node.free()
	_remove_variants()


func test_instance_loaded_emits_once_after_add_child_for_direct_calls() -> void:
	_write_variant(false, "DesktopProbe")
	_write_variant(true, "MobileProbe")
	for mobile: bool in [false, true]:
		var node: Node3D = _node(PROBE)
		var received: Array[Node] = []
		var parent_ok: Array[bool] = []
		var getter_ok: Array[bool] = []
		node.connect(
			"instance_loaded",
			func(loaded: Node) -> void:
				received.append(loaded)
				parent_ok.append(loaded.get_parent() == node)
				getter_ok.append(node.call("get_instance") == loaded)
		)
		var child: Node = node.call("instance_variant", mobile)
		check_eq(received.size(), 1, "emitted once (mobile=%s)" % mobile)
		if received.size() == 1:
			check_eq(received[0], child, "signal node matches return (mobile=%s)" % mobile)
			check(parent_ok[0], "added as child before emit (mobile=%s)" % mobile)
			check(getter_ok[0], "getter ready during emit (mobile=%s)" % mobile)
		check_eq(node.call("get_instance"), child, "getter matches return (mobile=%s)" % mobile)
		node.free()
	_remove_variants()


func test_instance_loaded_emits_once_when_ready_runs() -> void:
	_write_variant(false, "DesktopProbe")
	_write_variant(true, "MobileProbe")
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var node: Node3D = _node(PROBE)
	var received: Array[Node] = []
	var parent_ok: Array[bool] = []
	var getter_ok: Array[bool] = []
	node.connect(
		"instance_loaded",
		func(loaded: Node) -> void:
			received.append(loaded)
			parent_ok.append(loaded.get_parent() == node)
			getter_ok.append(node.call("get_instance") == loaded)
	)
	check_eq(node.call("get_instance"), null, "null before entering tree")
	tree.root.add_child(node)
	check_eq(received.size(), 1, "emitted once from _ready")
	var loaded: Node = node.call("get_instance")
	check(loaded != null, "getter populated after _ready")
	if received.size() == 1 and loaded != null:
		check_eq(received[0], loaded, "signal node matches getter")
		check(parent_ok[0], "added as child before emit in _ready")
		check(getter_ok[0], "getter matches node during emit in _ready")
		check_eq(loaded.owner, null, "runtime child stays unowned")
	tree.root.remove_child(node)
	node.free()
	_remove_variants()


func test_failed_loads_emit_nothing_and_leave_getter_null() -> void:
	_remove_variants()
	var missing: Node3D = _node(PROBE)
	var missing_emitted: Array[Node] = []
	missing.connect("instance_loaded", func(loaded: Node) -> void: missing_emitted.append(loaded))
	take_warnings()
	check_eq(missing.call("instance_variant", false), null, "missing returns null")
	check_eq(missing.call("get_instance"), null, "missing leaves getter null")
	check_eq(missing_emitted.size(), 0, "missing emits nothing")
	var missing_warnings: PackedStringArray = take_warnings()
	check_eq(missing_warnings.size(), 1, "missing warning logged")
	if missing_warnings.size() == 1:
		check(missing_warnings[0].contains("NmgVariantScene:"), "missing warning text")
	missing.free()

	_write_non_scene(false)
	var bad: Node3D = _node(NOT_A_SCENE)
	var bad_emitted: Array[Node] = []
	bad.connect("instance_loaded", func(loaded: Node) -> void: bad_emitted.append(loaded))
	take_warnings()
	check_eq(bad.call("instance_variant", false), null, "non-scene returns null")
	check_eq(bad.call("get_instance"), null, "non-scene leaves getter null")
	check_eq(bad_emitted.size(), 0, "non-scene emits nothing")
	var bad_warnings: PackedStringArray = take_warnings()
	check_eq(bad_warnings.size(), 1, "non-scene warning logged")
	if bad_warnings.size() == 1:
		check(bad_warnings[0].contains("NmgVariantScene:"), "non-scene warning text")
	bad.free()
	_remove_variants()


func test_replacement_updates_getter_and_emits_for_new_instance_only() -> void:
	_write_variant(false, "DesktopProbe", PROBE)
	_write_variant(false, "DesktopOther", OTHER)
	var node: Node3D = _node(PROBE)
	var first: Node = node.call("preview")
	check_eq(node.call("get_instance"), first, "getter returns first instance")

	var received: Array[Node] = []
	node.connect("instance_loaded", func(loaded: Node) -> void: received.append(loaded))
	node.set("scene_path", OTHER)
	var second: Node = node.call("preview")
	check(second != null and second != first, "preview created a new instance")
	check_eq(node.call("get_instance"), second, "getter updated to new instance")
	check_eq(node.get_child_count(), 1, "old child replaced")
	check_eq(received.size(), 1, "emitted once for replacement")
	if received.size() == 1:
		check_eq(received[0], second, "signal carried new instance only")

	received.clear()
	node.set("scene_path", ROOT + "/Missing/Missing.tscn")
	take_warnings()
	check_eq(node.call("preview"), null, "failed preview returns null")
	check_eq(node.call("get_instance"), null, "failed preview clears getter")
	check_eq(node.get_child_count(), 0, "failed preview leaves no child")
	check_eq(received.size(), 0, "failed preview emits nothing")
	check_eq(take_warnings().size(), 1, "failed preview warns once")

	node.set("scene_path", PROBE)
	var third: Node = node.call("instance_variant", false)
	check_eq(node.call("get_instance"), third, "getter tracks direct load")
	check_eq(received.size(), 1, "emitted once for direct load")
	received.clear()
	node.set("scene_path", "")
	check_eq(node.call("preview"), null, "empty preview returns null")
	check_eq(node.call("get_instance"), null, "empty preview clears getter")
	check_eq(node.get_child_count(), 0, "empty preview removes child")
	check_eq(received.size(), 0, "empty preview emits nothing")

	node.set("scene_path", PROBE)
	var fourth: Node = node.call("instance_variant", false)
	check_eq(node.call("get_instance"), fourth, "reloaded before direct failure")
	received.clear()
	node.set("scene_path", ROOT + "/Missing/Missing.tscn")
	take_warnings()
	check_eq(node.call("instance_variant", false), null, "direct replacement failure")
	check_eq(node.call("get_instance"), null, "direct replacement failure clears getter")
	check_eq(node.get_child_count(), 0, "direct replacement failure removes old child")
	check_eq(received.size(), 0, "direct replacement failure emits nothing")
	check_eq(take_warnings().size(), 1, "direct replacement failure warns once")
	node.free()
	_remove_variants()
