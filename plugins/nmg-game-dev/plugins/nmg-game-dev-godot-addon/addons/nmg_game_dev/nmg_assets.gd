@tool
extends Node
## NmgAssets autoload: routes asset paths to Desktop or Mobile variants and batches variant scene
## preloads with shared, opt-in async loading.
##
## @tool so NmgVariantScene can resolve its editor preview. Per-frame polling is enabled only while
## threaded loads are in flight, so idle frames carry zero cost.
##
## Finalized assets live at res://assets/<Category>/<Name>/<Desktop|Mobile>/<Name>.<ext>. Game code
## names the asset without the variant folder and lets this autoload pick it:
##     var path := NmgAssets.resolve_variant_path("res://assets/Props/Crate/Crate.glb")
## Platforms with the "mobile" or "web" feature tag get Mobile; every other platform gets Desktop.
##
## Preloading: call preload_variants(root) or preload_paths(paths) to request each distinct variant
## scene once, listen to preload_progress(completed, total) and preload_finished(failed_paths), and
## call release_preloaded() when the game no longer needs the held scenes. On non-headless builds,
## requests load off the main thread via ResourceLoader threaded loading. Under the headless display
## driver (--headless), requests fall back to synchronous loading on the next frame flush through
## the same deduplication, signal, hold, and release flow.
##
## Shared request and held-scene state is stored in static fields so the autoload and any direct
## NmgAssets script instance (including headless tests) observe the same loads.

## Emitted as each distinct variant path in a preload batch finishes loading (including failures).
## completed never decreases and reaches total before preload_finished is emitted.
signal preload_progress(completed: int, total: int)

## Emitted exactly once per preload call after every distinct variant path has finished loading.
## failed_paths lists resolved variant paths that could not be loaded as a PackedScene.
signal preload_finished(failed_paths: PackedStringArray)

const DESKTOP_FOLDER: String = "Desktop"
const MOBILE_FOLDER: String = "Mobile"
const VARIANT_SCENE_SCRIPT_PATH: String = "res://addons/nmg_game_dev/nmg_variant_scene.gd"

## Held preloaded PackedScene resources keyed by resolved variant path.
static var _held: Dictionary = {}
## In-flight requests keyed by resolved variant path.
## Each entry tracks threaded mode, hold policy, generation, warning state, batches, and waiters.
static var _in_flight: Dictionary = {}
## Variant paths waiting to load synchronously on the next frame flush (headless or no poller).
static var _sync_queue: Array[String] = []
## Batches that have cached/empty progress to emit on the next frame flush.
static var _deferred_batches: Array[Dictionary] = []
## Queued waiter notifications for paths that were already held when requested asynchronously.
static var _held_waiters: Array[Dictionary] = []
## Incremented by release_preloaded() so in-flight preloads from before release do not re-hold.
static var _hold_generation: int = 0
## Guards connecting SceneTree.process_frame more than once per flush cycle.
static var _sync_flush_scheduled: bool = false
## Active NmgAssets node in the scene tree used to poll threaded loads.
static var _poller: Node = null
## Optional test observer invoked once per real load request with the resolved variant path.
static var _request_observer: Callable = Callable()


func _enter_tree() -> void:
	if _poller == null or not is_instance_valid(_poller):
		_poller = self


func _ready() -> void:
	set_process(_has_threaded_requests())


func _exit_tree() -> void:
	if _poller == self:
		_poller = null


func _process(_delta: float) -> void:
	_poll_threaded_requests()
	if not _has_threaded_requests():
		set_process(false)


## Return the variant path for the running platform.
func resolve_variant_path(path: String) -> String:
	return resolve_variant_path_for(path, _is_mobile_platform())


## Return the variant path for an explicit choice of variant.
##
## A well-formed path is <dir>/<Folder>/<File> where File's basename equals Folder; the result is
## <dir>/<Folder>/<Mobile|Desktop>/<File>. Any other path is returned unchanged with a warning.
func resolve_variant_path_for(path: String, mobile: bool) -> String:
	return resolve_path_for(path, mobile)


## Preload every distinct variant scene referenced by NmgVariantScene nodes at or under root.
##
## Works whether root is inside or outside the scene tree. Empty scene_path values are skipped.
## Emits preload_progress as each distinct variant finishes and preload_finished once at the end.
func preload_variants(root: Node) -> void:
	var paths: PackedStringArray = PackedStringArray()
	if root != null:
		_collect_variant_scene_paths(root, paths)
	preload_paths(paths)


## Preload every distinct variant scene for the running platform from a list of variant-free paths.
##
## Duplicates are collapsed before loading so each distinct variant path is requested at most once.
## Loaded scenes remain held until release_preloaded() is called. Under --headless, loading falls
## back to synchronous loads on the next frame flush with the same signals and deduplication.
func preload_paths(paths: PackedStringArray) -> void:
	var mobile: bool = _is_mobile_platform()
	var seen_raw: Dictionary = {}
	var seen_variant: Dictionary = {}
	var variant_paths: PackedStringArray = PackedStringArray()
	for raw_path: String in paths:
		if seen_raw.has(raw_path):
			continue
		seen_raw[raw_path] = true
		var resolved: String = resolve_path_for(raw_path, mobile)
		if seen_variant.has(resolved):
			continue
		seen_variant[resolved] = true
		variant_paths.append(resolved)

	var batch: Dictionary = {
		"owner": self,
		"total": variant_paths.size(),
		"completed": 0,
		"deferred_hits": 0,
		"failed": PackedStringArray(),
		"finished": false,
	}
	if variant_paths.is_empty():
		_deferred_batches.append(batch)
		_schedule_sync_flush()
		return

	var needs_sync_flush: bool = false
	for variant_path: String in variant_paths:
		if _held.has(variant_path):
			batch["deferred_hits"] = int(batch["deferred_hits"]) + 1
			needs_sync_flush = true
			continue
		var entry: Dictionary = _ensure_request(variant_path, true)
		var batches: Array = entry["batches"]
		batches.append(batch)
		if not bool(entry["threaded"]):
			needs_sync_flush = true

	if int(batch["deferred_hits"]) > 0:
		_deferred_batches.append(batch)
	if needs_sync_flush:
		_schedule_sync_flush()


## Release all preloaded scenes currently held by NmgAssets.
##
## Any preload requests still in flight from before this call still emit their signals, but will
## not re-populate the held scene cache when they finish.
func release_preloaded() -> void:
	_hold_generation += 1
	_held.clear()


## Return the sorted list of resolved variant paths currently held by NmgAssets.
func get_preloaded_paths() -> PackedStringArray:
	var paths: PackedStringArray = PackedStringArray()
	for key: Variant in _held.keys():
		paths.append(str(key))
	paths.sort()
	return paths


## Static variant path resolver shared by NmgAssets instances and NmgVariantScene nodes without
## allocating temporary nodes.
static func resolve_path_for(path: String, mobile: bool) -> String:
	var reason: String = _malformed_reason_for(path)
	if not reason.is_empty():
		push_warning("NmgAssets: %s; returning %s unchanged." % [reason, path])
		return path
	var variant: String = MOBILE_FOLDER if mobile else DESKTOP_FOLDER
	return path.get_base_dir().path_join(variant).path_join(path.get_file())


## Return the held PackedScene for a resolved variant path, or null if it is not currently held.
static func get_held_variant(variant_path: String) -> PackedScene:
	var resource: Variant = _held.get(variant_path, null)
	return resource as PackedScene


## Register or clear an optional observer invoked once per real resource load request.
static func set_request_observer(observer: Callable) -> void:
	_request_observer = observer


## Request a resolved variant scene asynchronously for an NmgVariantScene node.
##
## Shares any in-flight request or held scene with preloads and other async nodes. Always invokes
## target._on_async_loaded(...) after the call returns (next frame flush under headless or when
## already held, or on threaded completion). Never holds standalone async loads in _held unless a
## preload batch also requested the same path.
static func request_variant_async(variant_path: String, target: Node, token: int) -> void:
	var waiter: Dictionary = {
		"target": target,
		"token": token,
	}
	if _held.has(variant_path):
		var packed: PackedScene = _held[variant_path] as PackedScene
		_held_waiters.append({
			"path": variant_path,
			"packed": packed,
			"waiter": waiter,
		})
		_schedule_sync_flush()
		return
	var entry: Dictionary = _ensure_request(variant_path, false)
	var waiters: Array = entry["waiters"]
	waiters.append(waiter)
	if not bool(entry["threaded"]):
		_schedule_sync_flush()


static func _is_mobile_platform() -> bool:
	return OS.has_feature("mobile") or OS.has_feature("web")


static func _is_headless() -> bool:
	return DisplayServer.get_name() == "headless"


static func _malformed_reason_for(path: String) -> String:
	if path.is_empty():
		return "the path is empty"
	if ("/%s/" % DESKTOP_FOLDER) in path or ("/%s/" % MOBILE_FOLDER) in path:
		return "the path already names a variant folder"
	var folder: String = path.get_base_dir().get_file()
	if folder.is_empty():
		return "the path has no parent folder"
	if path.get_file().get_basename() != folder:
		return "the file name does not match its folder %s" % folder
	return ""


static func _is_variant_scene(node: Node) -> bool:
	var script: Script = node.get_script() as Script
	while script != null:
		if script.resource_path == VARIANT_SCENE_SCRIPT_PATH:
			return true
		script = script.get_base_script()
	return false


static func _collect_variant_scene_paths(node: Node, out: PackedStringArray) -> void:
	if _is_variant_scene(node):
		var scene_path: String = str(node.get("scene_path"))
		if not scene_path.is_empty():
			out.append(scene_path)
	for child: Node in node.get_children():
		_collect_variant_scene_paths(child, out)


static func _ensure_request(variant_path: String, hold: bool) -> Dictionary:
	if _in_flight.has(variant_path):
		var existing: Dictionary = _in_flight[variant_path]
		if hold:
			existing["hold"] = true
			existing["hold_generation"] = _hold_generation
		return existing

	var entry: Dictionary = {
		"path": variant_path,
		"threaded": false,
		"hold": hold,
		"hold_generation": _hold_generation,
		"warned": false,
		"batches": [],
		"waiters": [],
		"pre_failed_reason": "",
	}
	_in_flight[variant_path] = entry
	_notify_request_observer(variant_path)

	if not ResourceLoader.exists(variant_path):
		entry["pre_failed_reason"] = "missing"
		_sync_queue.append(variant_path)
		return entry

	if not _is_headless() and _has_active_poller():
		var err: Error = ResourceLoader.load_threaded_request(variant_path)
		if err == OK:
			entry["threaded"] = true
			_poller.set_process(true)
			return entry
		entry["pre_failed_reason"] = "failed"
		_sync_queue.append(variant_path)
		return entry

	_sync_queue.append(variant_path)
	return entry


static func _has_active_poller() -> bool:
	return _poller != null and is_instance_valid(_poller) and _poller.is_inside_tree()


static func _has_threaded_requests() -> bool:
	for key: Variant in _in_flight.keys():
		var entry: Dictionary = _in_flight[key]
		if bool(entry["threaded"]):
			return true
	return false


static func _notify_request_observer(variant_path: String) -> void:
	if _request_observer.is_valid():
		_request_observer.call(variant_path)


static func _schedule_sync_flush() -> void:
	if _sync_flush_scheduled:
		return
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	if tree == null:
		return
	_sync_flush_scheduled = true
	tree.process_frame.connect(_flush_sync_requests, CONNECT_ONE_SHOT)


static func _flush_sync_requests() -> void:
	_sync_flush_scheduled = false

	var batches_to_flush: Array[Dictionary] = _deferred_batches.duplicate()
	_deferred_batches.clear()
	for batch: Dictionary in batches_to_flush:
		var hits: int = int(batch["deferred_hits"])
		batch["deferred_hits"] = 0
		if int(batch["total"]) == 0:
			_finish_batch(batch)
		else:
			for _i: int in hits:
				_advance_batch(batch, "", false)

	var waiters_to_notify: Array[Dictionary] = _held_waiters.duplicate()
	_held_waiters.clear()
	for item: Dictionary in waiters_to_notify:
		var waiter: Dictionary = item["waiter"]
		_notify_waiter(
			waiter,
			str(item["path"]),
			item["packed"] as PackedScene,
			"",
			false,
		)

	var paths_to_load: Array[String] = _sync_queue.duplicate()
	_sync_queue.clear()
	for variant_path: String in paths_to_load:
		if not _in_flight.has(variant_path):
			continue
		var entry: Dictionary = _in_flight[variant_path]
		var pre_failed: String = str(entry["pre_failed_reason"])
		if not pre_failed.is_empty():
			_complete_request(variant_path, null, pre_failed)
			continue
		var resource: Resource = load(variant_path)
		var packed: PackedScene = resource as PackedScene
		if packed == null:
			_complete_request(variant_path, null, "not_scene")
		else:
			_complete_request(variant_path, packed, "")


static func _poll_threaded_requests() -> void:
	for key: Variant in _in_flight.keys():
		var variant_path: String = str(key)
		if not _in_flight.has(variant_path):
			continue
		var entry: Dictionary = _in_flight[variant_path]
		if not bool(entry["threaded"]):
			continue
		var status: ResourceLoader.ThreadLoadStatus = ResourceLoader.load_threaded_get_status(
			variant_path
		)
		if status == ResourceLoader.THREAD_LOAD_IN_PROGRESS:
			continue
		if status == ResourceLoader.THREAD_LOAD_LOADED:
			var resource: Resource = ResourceLoader.load_threaded_get(variant_path)
			var packed: PackedScene = resource as PackedScene
			if packed == null:
				_complete_request(variant_path, null, "not_scene")
			else:
				_complete_request(variant_path, packed, "")
		else:
			_complete_request(variant_path, null, "failed")


static func _complete_request(
	variant_path: String,
	packed: PackedScene,
	failure_reason: String,
) -> void:
	if not _in_flight.has(variant_path):
		return
	var entry: Dictionary = _in_flight[variant_path]
	_in_flight.erase(variant_path)

	if packed != null and bool(entry["hold"]) and int(entry["hold_generation"]) == _hold_generation:
		_held[variant_path] = packed

	var batches: Array = entry["batches"]
	var warned: bool = bool(entry["warned"])
	if packed == null and not batches.is_empty() and not warned:
		_warn_batch_failure(variant_path, failure_reason)
		warned = true

	var failed: bool = packed == null
	for batch_variant: Variant in batches:
		var batch: Dictionary = batch_variant as Dictionary
		_advance_batch(batch, variant_path, failed)

	var waiters: Array = entry["waiters"]
	for waiter_variant: Variant in waiters:
		var waiter: Dictionary = waiter_variant as Dictionary
		var did_warn: bool = _notify_waiter(
			waiter,
			variant_path,
			packed,
			failure_reason,
			failed and not warned,
		)
		if did_warn:
			warned = true


static func _warn_batch_failure(variant_path: String, failure_reason: String) -> void:
	if failure_reason == "missing":
		push_warning("NmgAssets: %s does not exist; skipping preload." % variant_path)
	elif failure_reason == "not_scene":
		push_warning("NmgAssets: %s is not a scene; skipping preload." % variant_path)
	else:
		push_warning("NmgAssets: %s failed to load; skipping preload." % variant_path)


static func _advance_batch(batch: Dictionary, variant_path: String, failed: bool) -> void:
	if bool(batch["finished"]):
		return
	if failed:
		var failed_paths: PackedStringArray = batch["failed"]
		failed_paths.append(variant_path)
		batch["failed"] = failed_paths
	var completed: int = int(batch["completed"]) + 1
	batch["completed"] = completed
	var total: int = int(batch["total"])
	var owner: Node = batch["owner"] as Node
	if owner != null and is_instance_valid(owner):
		owner.preload_progress.emit(completed, total)
	if completed >= total:
		_finish_batch(batch)


static func _finish_batch(batch: Dictionary) -> void:
	if bool(batch["finished"]):
		return
	batch["finished"] = true
	var owner: Node = batch["owner"] as Node
	if owner != null and is_instance_valid(owner):
		var failed_paths: PackedStringArray = batch["failed"]
		owner.preload_finished.emit(failed_paths)


static func _notify_waiter(
	waiter: Dictionary,
	variant_path: String,
	packed: PackedScene,
	failure_reason: String,
	should_warn: bool,
) -> bool:
	var raw_target: Variant = waiter["target"]
	if not is_instance_valid(raw_target):
		return false
	var node: Node = raw_target as Node
	if node == null or not node.is_inside_tree():
		return false
	var token: int = int(waiter["token"])
	return bool(
		node.call("_on_async_loaded", variant_path, packed, failure_reason, token, should_warn)
	)
