extends "res://addons/nmg_game_dev/tests/nmg_test_case.gd"
## NmgVariantScene: the variant-neutral loader /design puts in a region for its terrain.
##
## Variant scenes are written under user:// for each test and removed afterwards, so the tests do
## not depend on what the host project's res://assets/ holds.

const NmgAssetsScript: GDScript = preload("res://addons/nmg_game_dev/nmg_assets.gd")
const VariantSceneScript: GDScript = preload("res://addons/nmg_game_dev/nmg_variant_scene.gd")
const VALLEY: String = "res://assets/Terrain/Valley/Valley.tscn"
const ROOT: String = "user://nmg_variant_scene_test"
const PROBE: String = ROOT + "/Probe/Probe.tscn"
const OTHER: String = ROOT + "/Other/Other.tscn"
const THIRD: String = ROOT + "/Third/Third.tscn"
const NOT_A_SCENE: String = ROOT + "/NotAScene/NotAScene.tres"


func _node(path: String) -> Node3D:
	var node: Node3D = VariantSceneScript.new()
	node.set("scene_path", path)
	return node


func _assets() -> Node:
	return NmgAssetsScript.new()


func _running_mobile() -> bool:
	return OS.has_feature("mobile") or OS.has_feature("web")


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
	_remove_asset(THIRD)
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


func _reset_shared_assets(assets: Node) -> void:
	NmgAssetsScript.set_request_observer(Callable())
	assets.call("release_preloaded")


func _free_assets(assets: Node) -> void:
	_reset_shared_assets(assets)
	# Wait one frame in case we just resumed from `await assets.preload_finished` while it emitted.
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	await tree.process_frame
	assets.free()


func test_preload_variants_from_root_deduplicates_and_reuses_held_scenes() -> void:
	var mobile: bool = _running_mobile()
	_write_variant(mobile, "ProbeScene", PROBE)
	_write_variant(mobile, "OtherScene", OTHER)
	var assets: Node = _assets()
	_reset_shared_assets(assets)
	var counts: Dictionary = {}
	NmgAssetsScript.set_request_observer(func(path: String) -> void:
		counts[path] = int(counts.get(path, 0)) + 1
	)

	var root: Node3D = Node3D.new()
	var n1: Node3D = _node(PROBE)
	var n2: Node3D = _node(PROBE)
	var nested: Node3D = Node3D.new()
	var n3: Node3D = _node(OTHER)
	var empty_node: Node3D = _node("")
	root.add_child(n1)
	root.add_child(n2)
	nested.add_child(n3)
	nested.add_child(empty_node)
	root.add_child(nested)

	var progress_events: Array[Vector2i] = []
	var finished_calls: Array[PackedStringArray] = []
	assets.connect(
		"preload_progress",
		func(completed: int, total: int) -> void:
			progress_events.append(Vector2i(completed, total))
	)
	assets.connect(
		"preload_finished",
		func(failed: PackedStringArray) -> void: finished_calls.append(failed)
	)

	take_warnings()
	assets.call("preload_variants", root)
	await assets.preload_finished

	var probe_variant: String = _variant_path_for(mobile, PROBE)
	var other_variant: String = _variant_path_for(mobile, OTHER)
	check_eq(int(counts.get(probe_variant, 0)), 1, "probe requested once")
	check_eq(int(counts.get(other_variant, 0)), 1, "other requested once")
	check_eq(progress_events.size(), 2, "two progress updates for two distinct variants")
	if progress_events.size() == 2:
		check_eq(progress_events[0], Vector2i(1, 2), "first progress event")
		check_eq(progress_events[1], Vector2i(2, 2), "second progress event")
	check_eq(finished_calls.size(), 1, "preload_finished emitted once")
	if finished_calls.size() == 1:
		check_eq(finished_calls[0].size(), 0, "no failed paths")
	check_eq(take_warnings().size(), 0, "no warnings for valid root or empty node")

	# Adding the root triggers synchronous instancing from the held scenes without new requests.
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	tree.root.add_child(root)
	check(n1.call("get_instance") != null, "n1 instanced")
	check(n2.call("get_instance") != null, "n2 instanced")
	check(n3.call("get_instance") != null, "n3 instanced")
	check(n1.call("get_instance") != n2.call("get_instance"), "distinct instances for shared path")
	check_eq(String(n1.call("get_instance").name), "ProbeScene", "n1 variant name")
	check_eq(String(n3.call("get_instance").name), "OtherScene", "n3 variant name")
	check_eq(int(counts.get(probe_variant, 0)), 1, "probe not re-requested on ready")
	check_eq(int(counts.get(other_variant, 0)), 1, "other not re-requested on ready")
	check_eq(take_warnings().size(), 2, "empty placeholder warns via NmgAssets and NmgVariantScene")

	tree.root.remove_child(root)
	root.free()
	await _free_assets(assets)
	_remove_variants()


func test_preload_paths_deduplicates_and_reports_progress() -> void:
	var mobile: bool = _running_mobile()
	_write_variant(mobile, "ProbeScene", PROBE)
	_write_variant(mobile, "OtherScene", OTHER)
	_write_variant(mobile, "ThirdScene", THIRD)
	var assets: Node = _assets()
	_reset_shared_assets(assets)
	var counts: Dictionary = {}
	NmgAssetsScript.set_request_observer(func(path: String) -> void:
		counts[path] = int(counts.get(path, 0)) + 1
	)

	var progress_events: Array[Vector2i] = []
	var finished_calls: Array[PackedStringArray] = []
	assets.connect(
		"preload_progress",
		func(completed: int, total: int) -> void:
			progress_events.append(Vector2i(completed, total))
	)
	assets.connect(
		"preload_finished",
		func(failed: PackedStringArray) -> void: finished_calls.append(failed)
	)

	take_warnings()
	assets.call("preload_paths", PackedStringArray([PROBE, OTHER, PROBE, THIRD, OTHER]))
	await assets.preload_finished

	for base: String in [PROBE, OTHER, THIRD]:
		check_eq(
			int(counts.get(_variant_path_for(mobile, base), 0)),
			1,
			"%s requested once" % base,
		)
	check_eq(progress_events.size(), 3, "three progress events")
	var last_completed: int = 0
	for ev: Vector2i in progress_events:
		check(ev.x >= last_completed, "progress never decreases")
		check_eq(ev.y, 3, "progress total is 3")
		last_completed = ev.x
	check_eq(last_completed, 3, "progress reaches N")
	check_eq(finished_calls.size(), 1, "preload_finished emitted once")
	if finished_calls.size() == 1:
		check_eq(finished_calls[0].size(), 0, "no failed paths")
	check_eq(take_warnings().size(), 0, "no warnings")

	await _free_assets(assets)
	_remove_variants()


func test_empty_preload_finishes_once_without_warnings() -> void:
	var assets: Node = _assets()
	_reset_shared_assets(assets)
	var finished_calls: Array[PackedStringArray] = []
	assets.connect(
		"preload_finished",
		func(failed: PackedStringArray) -> void: finished_calls.append(failed)
	)

	take_warnings()
	assets.call("preload_paths", PackedStringArray())
	await assets.preload_finished
	check_eq(finished_calls.size(), 1, "empty path list emits once")
	if finished_calls.size() == 1:
		check_eq(finished_calls[0].size(), 0, "empty path list has no failures")
	check_eq(take_warnings().size(), 0, "empty path list logs no warnings")

	finished_calls.clear()
	var empty_root: Node3D = Node3D.new()
	assets.call("preload_variants", empty_root)
	await assets.preload_finished
	check_eq(finished_calls.size(), 1, "empty root emits once")
	if finished_calls.size() == 1:
		check_eq(finished_calls[0].size(), 0, "empty root has no failures")
	check_eq(take_warnings().size(), 0, "empty root logs no warnings")

	empty_root.free()
	await _free_assets(assets)


func test_preload_failure_warns_once_per_path_and_continues() -> void:
	var mobile: bool = _running_mobile()
	_write_variant(mobile, "ProbeScene", PROBE)
	_write_variant(mobile, "OtherScene", OTHER)
	_write_non_scene(mobile)
	var missing: String = ROOT + "/Missing/Missing.tscn"
	var missing_variant: String = _variant_path_for(mobile, missing)
	var non_scene_variant: String = _variant_path_for(mobile, NOT_A_SCENE)
	var assets: Node = _assets()
	_reset_shared_assets(assets)

	var progress_events: Array[Vector2i] = []
	var finished_calls: Array[PackedStringArray] = []
	assets.connect(
		"preload_progress",
		func(completed: int, total: int) -> void:
			progress_events.append(Vector2i(completed, total))
	)
	assets.connect(
		"preload_finished",
		func(failed: PackedStringArray) -> void: finished_calls.append(failed)
	)

	take_warnings()
	assets.call("preload_paths", PackedStringArray([PROBE, missing, NOT_A_SCENE, OTHER]))
	await assets.preload_finished

	var warnings: PackedStringArray = take_warnings()
	check_eq(warnings.size(), 2, "one warning per failed path")
	var warned_missing: bool = false
	var warned_non_scene: bool = false
	for w: String in warnings:
		if w.contains("NmgAssets:") and w.contains(missing_variant):
			warned_missing = true
		if w.contains("NmgAssets:") and w.contains(non_scene_variant):
			warned_non_scene = true
	check(warned_missing, "NmgAssets warning names missing path")
	check(warned_non_scene, "NmgAssets warning names non-scene path")
	check_eq(progress_events.size(), 4, "progress reported for all 4 paths")
	if progress_events.size() == 4:
		check_eq(progress_events[3], Vector2i(4, 4), "progress reaches 4/4")
	check_eq(finished_calls.size(), 1, "preload_finished emitted once")
	if finished_calls.size() == 1:
		check_eq(finished_calls[0].size(), 2, "two failed paths reported")
		check(finished_calls[0].has(missing_variant), "failed includes missing")
		check(finished_calls[0].has(non_scene_variant), "failed includes non-scene")
	var held: PackedStringArray = assets.call("get_preloaded_paths")
	check(held.has(_variant_path_for(mobile, PROBE)), "probe still loaded")
	check(held.has(_variant_path_for(mobile, OTHER)), "other still loaded")
	check_eq(held.size(), 2, "only valid scenes held")

	await _free_assets(assets)
	_remove_variants()


func test_preloaded_scenes_stay_held_until_released() -> void:
	var mobile: bool = _running_mobile()
	_write_variant(mobile, "ProbeScene", PROBE)
	_write_variant(mobile, "OtherScene", OTHER)
	var assets: Node = _assets()
	_reset_shared_assets(assets)

	var probe_variant: String = _variant_path_for(mobile, PROBE)
	var other_variant: String = _variant_path_for(mobile, OTHER)
	assets.call("preload_paths", PackedStringArray([PROBE, OTHER]))
	await assets.preload_finished

	var held_before: PackedStringArray = assets.call("get_preloaded_paths")
	check_eq(held_before.size(), 2, "both variants held after preload")
	check(held_before.has(probe_variant), "probe held")
	check(held_before.has(other_variant), "other held")
	check(NmgAssetsScript.get_held_variant(probe_variant) != null, "probe PackedScene held")

	assets.call("release_preloaded")
	var held_after: PackedStringArray = assets.call("get_preloaded_paths")
	check_eq(held_after.size(), 0, "no variants held after release")
	check_eq(NmgAssetsScript.get_held_variant(probe_variant), null, "probe reference dropped")
	check_eq(NmgAssetsScript.get_held_variant(other_variant), null, "other reference dropped")

	await _free_assets(assets)
	_remove_variants()


func test_async_node_defers_instancing_and_emits_once() -> void:
	var mobile: bool = _running_mobile()
	_write_variant(mobile, "ProbeScene", PROBE)
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var assets: Node = _assets()
	_reset_shared_assets(assets)

	var node: Node3D = _node(PROBE)
	node.set("async_load", true)
	var received: Array[Node] = []
	node.connect(
		"instance_loaded",
		func(loaded: Node) -> void:
			received.append(loaded)
			check_eq(loaded.get_parent(), node, "async child added before emit")
			check_eq(node.call("get_instance"), loaded, "async getter ready during emit")
	)

	take_warnings()
	tree.root.add_child(node)
	check_eq(node.get_child_count(), 0, "_ready returns without instancing")
	check_eq(node.call("get_instance"), null, "getter null right after _ready")
	check_eq(received.size(), 0, "instance_loaded not emitted inside _ready")

	await tree.process_frame
	check_eq(received.size(), 1, "instance_loaded emitted once after load completes")
	var loaded: Node = node.call("get_instance")
	check(loaded != null, "getter populated after async completion")
	if loaded != null:
		check_eq(loaded.owner, null, "async child is unowned")
		check_eq(String(loaded.name), "ProbeScene", "async loaded correct variant")
		check_eq(node.get_child_count(), 1, "exactly one child added")
	check_eq(take_warnings().size(), 0, "no warnings on async load")

	tree.root.remove_child(node)
	node.free()
	_reset_shared_assets(assets)
	assets.free()
	_remove_variants()


func test_async_nodes_share_request_across_nodes_and_preload() -> void:
	var mobile: bool = _running_mobile()
	_write_variant(mobile, "ProbeScene", PROBE)
	_write_variant(mobile, "OtherScene", OTHER)
	_write_variant(mobile, "ThirdScene", THIRD)
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var assets: Node = _assets()
	_reset_shared_assets(assets)
	var counts: Dictionary = {}
	NmgAssetsScript.set_request_observer(func(path: String) -> void:
		counts[path] = int(counts.get(path, 0)) + 1
	)

	# Case 1: Two async nodes share one in-flight request (no preload).
	var o1: Node3D = _node(OTHER)
	var o2: Node3D = _node(OTHER)
	o1.set("async_load", true)
	o2.set("async_load", true)
	tree.root.add_child(o1)
	tree.root.add_child(o2)
	await tree.process_frame
	check_eq(int(counts.get(_variant_path_for(mobile, OTHER), 0)), 1, "two async nodes share 1")
	check(o1.call("get_instance") != null, "o1 loaded")
	check(o2.call("get_instance") != null, "o2 loaded")
	check(o1.call("get_instance") != o2.call("get_instance"), "distinct instances")

	# Case 2: Async nodes reuse an already-finished preload without new requests.
	assets.call("preload_paths", PackedStringArray([PROBE]))
	await assets.preload_finished
	var p1: Node3D = _node(PROBE)
	var p2: Node3D = _node(PROBE)
	p1.set("async_load", true)
	p2.set("async_load", true)
	tree.root.add_child(p1)
	tree.root.add_child(p2)
	await tree.process_frame
	check_eq(int(counts.get(_variant_path_for(mobile, PROBE), 0)), 1, "reused finished preload")
	check(p1.call("get_instance") != null and p2.call("get_instance") != null, "both loaded")
	check(p1.call("get_instance") != p2.call("get_instance"), "distinct preloaded instances")

	# Case 3: Async node shares an in-flight preload started on the same frame.
	assets.call("preload_paths", PackedStringArray([THIRD]))
	var t1: Node3D = _node(THIRD)
	t1.set("async_load", true)
	tree.root.add_child(t1)
	await tree.process_frame
	check_eq(int(counts.get(_variant_path_for(mobile, THIRD), 0)), 1, "shared in-flight preload")
	check(t1.call("get_instance") != null, "t1 loaded from shared preload")

	for n: Node in [o1, o2, p1, p2, t1]:
		tree.root.remove_child(n)
		n.free()
	_reset_shared_assets(assets)
	assets.free()
	_remove_variants()


func test_async_failure_and_removed_or_freed_nodes() -> void:
	var mobile: bool = _running_mobile()
	_write_variant(mobile, "ProbeScene", PROBE)
	_write_non_scene(mobile)
	var missing: String = ROOT + "/Missing/Missing.tscn"
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var assets: Node = _assets()
	_reset_shared_assets(assets)

	# Missing variant logs NmgVariantScene warning and leaves getter null.
	var missing_node: Node3D = _node(missing)
	missing_node.set("async_load", true)
	var missing_emitted: Array[Node] = []
	missing_node.connect(
		"instance_loaded",
		func(loaded: Node) -> void: missing_emitted.append(loaded)
	)
	take_warnings()
	tree.root.add_child(missing_node)
	await tree.process_frame
	var missing_warnings: PackedStringArray = take_warnings()
	check_eq(missing_warnings.size(), 1, "async missing warns once")
	if missing_warnings.size() == 1:
		check(missing_warnings[0].contains("NmgVariantScene:"), "async missing warning prefix")
	check_eq(missing_node.get_child_count(), 0, "async missing adds no child")
	check_eq(missing_node.call("get_instance"), null, "async missing getter null")
	check_eq(missing_emitted.size(), 0, "async missing emits nothing")
	tree.root.remove_child(missing_node)
	missing_node.free()

	# Non-scene variant logs NmgVariantScene warning and leaves getter null.
	var bad_node: Node3D = _node(NOT_A_SCENE)
	bad_node.set("async_load", true)
	var bad_emitted: Array[Node] = []
	bad_node.connect("instance_loaded", func(loaded: Node) -> void: bad_emitted.append(loaded))
	take_warnings()
	tree.root.add_child(bad_node)
	await tree.process_frame
	var bad_warnings: PackedStringArray = take_warnings()
	check_eq(bad_warnings.size(), 1, "async non-scene warns once")
	if bad_warnings.size() == 1:
		check(bad_warnings[0].contains("NmgVariantScene:"), "async non-scene warning prefix")
	check_eq(bad_node.get_child_count(), 0, "async non-scene adds no child")
	check_eq(bad_node.call("get_instance"), null, "async non-scene getter null")
	check_eq(bad_emitted.size(), 0, "async non-scene emits nothing")
	tree.root.remove_child(bad_node)
	bad_node.free()

	# Removed valid node, freed valid node, and removed missing node all complete silently.
	var removed_valid: Node3D = _node(PROBE)
	removed_valid.set("async_load", true)
	var removed_emitted: Array[Node] = []
	removed_valid.connect(
		"instance_loaded",
		func(loaded: Node) -> void: removed_emitted.append(loaded)
	)
	var freed_valid: Node3D = _node(PROBE)
	freed_valid.set("async_load", true)
	var removed_missing: Node3D = _node(missing)
	removed_missing.set("async_load", true)
	take_warnings()
	tree.root.add_child(removed_valid)
	tree.root.add_child(freed_valid)
	tree.root.add_child(removed_missing)
	tree.root.remove_child(removed_valid)
	tree.root.remove_child(freed_valid)
	freed_valid.free()
	tree.root.remove_child(removed_missing)
	await tree.process_frame
	check_eq(take_warnings().size(), 0, "removed/freed nodes log no warnings")
	check_eq(removed_valid.get_child_count(), 0, "removed node gets no child")
	check_eq(removed_valid.call("get_instance"), null, "removed node getter stays null")
	check_eq(removed_emitted.size(), 0, "removed node emits nothing")
	removed_valid.free()
	removed_missing.free()

	_reset_shared_assets(assets)
	assets.free()
	_remove_variants()


func test_repeat_preload_instance_release_cycle_is_error_free() -> void:
	var mobile: bool = _running_mobile()
	_write_variant(mobile, "ProbeScene", PROBE)
	_write_variant(mobile, "OtherScene", OTHER)
	var assets: Node = _assets()
	_reset_shared_assets(assets)

	for cycle: int in [1, 2]:
		take_warnings()
		var finished: Array[PackedStringArray] = []
		var on_finished: Callable = func(failed: PackedStringArray) -> void:
			finished.append(failed)
		assets.connect("preload_finished", on_finished)
		assets.call("preload_paths", PackedStringArray([PROBE, OTHER]))
		await assets.preload_finished
		assets.disconnect("preload_finished", on_finished)
		check_eq(finished.size(), 1, "cycle %d finished once" % cycle)
		if finished.size() == 1:
			check_eq(finished[0].size(), 0, "cycle %d has no failures" % cycle)
		var p_node: Node3D = _node(PROBE)
		var o_node: Node3D = _node(OTHER)
		var p_child: Node = p_node.call("instance_variant", mobile)
		var o_child: Node = o_node.call("instance_variant", mobile)
		check(p_child != null and String(p_child.name) == "ProbeScene", "cycle %d probe" % cycle)
		check(o_child != null and String(o_child.name) == "OtherScene", "cycle %d other" % cycle)
		p_node.free()
		o_node.free()
		assets.call("release_preloaded")
		check_eq(assets.call("get_preloaded_paths").size(), 0, "cycle %d released" % cycle)
		check_eq(take_warnings().size(), 0, "cycle %d has no warnings" % cycle)

	await _free_assets(assets)
	_remove_variants()


func test_default_async_load_is_false_and_preview_stays_sync() -> void:
	var mobile: bool = _running_mobile()
	_write_variant(false, "DesktopProbe", PROBE)
	_write_variant(true, "MobileProbe", PROBE)
	var tree: SceneTree = Engine.get_main_loop() as SceneTree

	var default_node: Node3D = _node(PROBE)
	check_eq(bool(default_node.get("async_load")), false, "async_load defaults to false")
	tree.root.add_child(default_node)
	var child: Node = default_node.call("get_instance")
	check(child != null, "default runtime node instances synchronously in _ready")
	if child != null:
		check_eq(
			String(child.name),
			"MobileProbe" if mobile else "DesktopProbe",
			"default variant selected",
		)
	tree.root.remove_child(default_node)
	default_node.free()

	var preview_node: Node3D = _node(PROBE)
	preview_node.set("async_load", true)
	var preview_child: Node = preview_node.call("preview")
	check(preview_child != null, "preview stays synchronous even with async_load true")
	if preview_child != null:
		check_eq(String(preview_child.name), "DesktopProbe", "preview loads Desktop")
		check_eq(preview_child.owner, null, "preview child stays unowned")
	preview_node.free()
	_remove_variants()


func test_release_during_in_flight_preload_does_not_rehold() -> void:
	var mobile: bool = _running_mobile()
	_write_variant(mobile, "ProbeScene", PROBE)
	var assets: Node = _assets()
	_reset_shared_assets(assets)
	var finished_calls: Array[PackedStringArray] = []
	assets.connect(
		"preload_finished",
		func(failed: PackedStringArray) -> void: finished_calls.append(failed)
	)

	assets.call("preload_paths", PackedStringArray([PROBE]))
	assets.call("release_preloaded")
	await assets.preload_finished
	check_eq(finished_calls.size(), 1, "still emits preload_finished after mid-flight release")
	check_eq(assets.call("get_preloaded_paths").size(), 0, "does not re-hold after release")

	await _free_assets(assets)
	_remove_variants()
