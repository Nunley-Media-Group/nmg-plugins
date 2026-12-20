extends Node
## NmgLaunch autoload: launch options, the autoplay signal, the test save folder, run timeout, and
## the in-game screenshot (#251, #320, #331, #334). It has no per-frame hook.
##
## Options read the same on desktop and web. On desktop they come after "--" on the command line;
## on web they come from the URL hash:
##     godot --path game -- --hour=12 --at=Forest        (desktop)
##     https://example.com/game/#hour=12&at=Forest        (web)
##     var at: String = NmgLaunch.get_option("at", "Town")
## A bare flag such as --nmg-autoplay or #nmg-autoplay reads "true".
##
## The framework reads these flags: --nmg-autoplay emits autoplay_requested once the main scene's
## _ready has run, so a main scene that connects in its own _ready receives it; --nmg-test-saves
## makes save_dir() return a test folder; --nmg-timeout=<seconds> bounds the whole run in
## wall-clock time; --nmg-shot=<path> saves the root viewport as a PNG. Any quit NmgLaunch performs
## runs the clean shutdown sequence below before exiting.
##
## Run timeout (--nmg-timeout=<seconds>):
##   - Positive number (integer or decimal, for example --nmg-timeout=30 or --nmg-timeout=2.5).
##     Bare flags, non-numbers, zero, and negative values fail immediately with an error naming the
##     option and value and exit code 1.
##   - Measured in wall-clock time (Time.get_ticks_msec) from when NmgLaunch reads its options,
##     ignoring pause state and Engine.time_scale.
##   - When the limit passes while frames are running, NmgLaunch prints an error naming
##     --nmg-timeout and the limit and quits through the shutdown sequence with exit code 124
##     (including about_to_quit(124), with or without --nmg-shot).
##   - On desktop, a watchdog thread also forces exit after a short grace period (1.0 s) if the main
##     thread stops processing frames, printing the same error line to stderr and ending the process
##     with a non-zero exit code (skipping clean shutdown).
##   - Separate from --nmg-shot-after (which stays the shot's scene-tree timer) and from
##     NMG_GODOT_TIMEOUT_S (which bounds subprocesses outside Godot). With both --nmg-timeout and
##     --nmg-shot, whichever ends the run first wins and the other does nothing.
##
## Timed vs event mode:
##   - Without --nmg-shot-on (timed mode): --nmg-shot-after=<seconds> is the capture delay before
##     saving one PNG to --nmg-shot. Calls to request_shot() are ignored and return false.
##   - With --nmg-shot-on=<names> (event mode): names is a comma-separated list or "any". Game code
##     triggers captures with NmgLaunch.request_shot(name). One selected name (or "any") saves to
##     --nmg-shot; several names save beside it as <dir>/<stem>-<name>.png. --nmg-shot-after is
##     the timeout waiting for all selected names (exits 1 naming missing shots; no fallback PNG).
##   - NmgLaunch never pauses the tree before capture. The saved frame is the first one drawn after
##     the request (RenderingServer.frame_post_draw). The timer uses create_timer defaults, so it
##     keeps counting while the tree is paused and follows Engine.time_scale.
##   - Outside a shot run (no --nmg-shot), request_shot() is a silent no-op returning false.
##
## Shutdown sequence (in exact order):
##   1. Emit about_to_quit(exit_code) once (0 saved PNG(s), 1 failure/shot timeout, 124 timeout).
##   2. Propagate NOTIFICATION_WM_CLOSE_REQUEST through the scene tree.
##   3. Release any screenshot Image held by NmgLaunch.
##   4. Free the current scene (running every node's _exit_tree).
##   5. Wait for at least one processed frame (works while the tree is paused).
##   6. Quit via a deferred get_tree().quit(exit_code), even if auto_accept_quit is off.
##
## Cleanup done in an about_to_quit handler must finish without awaiting past the next frame.
## The sequence never runs unless NmgLaunch itself ends the run (--nmg-shot or --nmg-timeout).

signal autoplay_requested

## Emitted once before NmgLaunch quits, carrying the exit code (0 saved PNG(s), 1 failure/shot
## timeout, 124 --nmg-timeout). Handlers must finish without awaiting past the next frame.
signal about_to_quit(exit_code: int)

const TEST_SAVE_DIR: String = "user://nmg-test/"
const DEFAULT_SAVE_DIR: String = "user://"
const AUTOPLAY_WAIT_FRAMES: int = 600
const TIMEOUT_EXIT_CODE: int = 124
const WATCHDOG_GRACE_MS: int = 1000
const WATCHDOG_POLL_MS: int = 50
## Brief pause after freeing the current scene so Godot's audio thread drains stopped playbacks
## before quit() (prevents AudioStreamPlaybackWAV / AudioStreamWAV leaks under Dummy audio).
const SHUTDOWN_DRAIN_S: float = 0.2

var _options: Dictionary = {}
var _configured: bool = false
var _autoplay_sent: bool = false
var _quit_started: bool = false
var _captured_image: Image = null
var _shot_mode: String = "none"
var _shot_any: bool = false
var _shot_targets: Array[String] = []
var _shot_claimed: Dictionary = {}
var _shot_captured: Dictionary = {}
var _shot_timed_out: bool = false
var _pending_event_shots: Array[Dictionary] = []
var _capture_loop_running: bool = false
var _timeout_seconds: float = -1.0
var _timeout_label: String = ""
var _timeout_deadline_ms: int = -1
var _timeout_invalid: bool = false
var _timeout_error: String = ""
var _watchdog_thread: Thread = null
var _watchdog_state: Dictionary = {}
var _watchdog_mutex: Mutex = null
var _watchdog_enabled: bool = true
## Optional test seam replacing Time.get_ticks_msec().
var _clock_override: Callable = Callable()
## Optional test seam replacing get_tree().quit(exit_code).
var _quit_override: Callable = Callable()
## Optional test seam replacing viewport capture in _take_shot() and event mode.
var _capture_override: Callable = Callable()
## Optional test seam replacing push_error when a shot save fails or times out.
var _error_override: Callable = Callable()
## Optional test seam replacing RenderingServer.frame_post_draw in event mode.
var _frame_wait_override: Callable = Callable()


## Read the launch options, unless configure() already set them before the node entered the tree.
func _ready() -> void:
	if not _configured:
		configure(OS.get_cmdline_user_args(), _web_hash())
	if _timeout_invalid:
		_report_error(_timeout_error)
		await _shutdown(1)
		return
	if _timeout_seconds > 0.0:
		_start_watchdog()
		_watch_timeout()
	if _shot_mode == "timed":
		_take_shot()
	elif _shot_mode == "event":
		_start_event_shot_timeout()
	if has_option("nmg-autoplay"):
		_autoplay_when_scene_ready()


func _exit_tree() -> void:
	_stop_watchdog()


## Replace the parsed options with those in user_args and url_hash. A "--name=value" argument (or a
## bare "--name") is read; other arguments are ignored. The hash is read after the arguments, so it
## wins when a name appears in both.
func configure(user_args: PackedStringArray, url_hash: String) -> void:
	_options.clear()
	_configured = true
	for token: String in user_args:
		if token.begins_with("--"):
			_store_pair(token.substr(2), false)
	for part: String in url_hash.trim_prefix("#").split("&", false):
		_store_pair(part, true)
	_init_shot_mode()
	_init_timeout()


## Return the value of option name, or default_value when the option was not given.
func get_option(name: String, default_value: String = "") -> String:
	if not _options.has(name):
		return default_value
	return str(_options[name])


func has_option(name: String) -> bool:
	return _options.has(name)


## Return the folder saves go to. With --nmg-test-saves it is TEST_SAVE_DIR, created on demand, so
## test runs never touch the player's saves; otherwise it is DEFAULT_SAVE_DIR.
func save_dir() -> String:
	if not has_option("nmg-test-saves"):
		return DEFAULT_SAVE_DIR
	DirAccess.make_dir_recursive_absolute(TEST_SAVE_DIR)
	return TEST_SAVE_DIR


## Emit autoplay_requested. Only the first call emits, so the game can call it from anywhere.
func request_autoplay() -> void:
	if _autoplay_sent:
		return
	_autoplay_sent = true
	autoplay_requested.emit()


## Request a screenshot of the next drawn frame in event mode (--nmg-shot-on).
##
## Returns true when accepted for capture, or false when ignored (outside a shot run, in timed
## mode, name not selected, already requested, or after timeout/shutdown).
func request_shot(shot_name: String = "") -> bool:
	if _shot_mode != "event" or _quit_started or _shot_timed_out:
		return false
	var key: String = "any" if _shot_any else shot_name
	if not _shot_any:
		if not _shot_targets.has(shot_name) or _shot_claimed.has(shot_name):
			return false
	elif _shot_claimed.has("any"):
		return false
	_shot_claimed[key] = true
	var selected_count: int = 1 if _shot_any else _shot_targets.size()
	var target_path: String = shot_output_path(get_option("nmg-shot"), shot_name, selected_count)
	_pending_event_shots.append({"key": key, "path": target_path})
	_schedule_event_capture()
	return true


## Derive the output PNG path for a selected shot name.
## One selected name (or "any") saves to base_path; several save to <dir>/<stem>-<name>.png.
static func shot_output_path(base_path: String, shot_name: String, selected_count: int) -> String:
	if selected_count <= 1 or shot_name.is_empty():
		return base_path
	var dir: String = base_path.get_base_dir()
	var file_name: String = base_path.get_file()
	var ext: String = file_name.get_extension()
	var stem: String = file_name.get_basename()
	var derived: String = (
		"%s-%s.%s" % [stem, shot_name, ext] if not ext.is_empty() else "%s-%s" % [stem, shot_name]
	)
	return derived if dir.is_empty() else dir.path_join(derived)


func _init_shot_mode() -> void:
	_shot_any = false
	_shot_targets.clear()
	_shot_claimed.clear()
	_shot_captured.clear()
	_shot_timed_out = false
	_pending_event_shots.clear()
	if not has_option("nmg-shot"):
		_shot_mode = "none"
		return
	if not has_option("nmg-shot-on"):
		_shot_mode = "timed"
		return
	_shot_mode = "event"
	var raw_on: String = get_option("nmg-shot-on", "").strip_edges()
	if raw_on == "any":
		_shot_any = true
		_shot_targets.append("any")
		return
	for part: String in raw_on.split(",", false):
		var token: String = part.strip_edges()
		if not token.is_empty() and not _shot_targets.has(token):
			_shot_targets.append(token)
	if _shot_targets.size() == 1 and _shot_targets[0] == "any":
		_shot_any = true


func _web_hash() -> String:
	if not OS.has_feature("web"):
		return ""
	var value: Variant = JavaScriptBridge.eval("window.location.hash", true)
	return "" if value == null else str(value)


func _store_pair(pair: String, decode: bool) -> void:
	var split: int = pair.find("=")
	var option_name: String = pair if split < 0 else pair.substr(0, split)
	var value: String = "true" if split < 0 else pair.substr(split + 1)
	if decode:
		option_name = option_name.uri_decode()
		value = value.uri_decode()
	if not option_name.is_empty():
		_options[option_name] = value


## The autoload's _ready runs before the main scene's _ready, even when the main scene is already
## current, so wait at least one frame, then until the current scene is ready.
func _autoplay_when_scene_ready() -> void:
	for _frame: int in AUTOPLAY_WAIT_FRAMES:
		await get_tree().process_frame
		var scene: Node = get_tree().current_scene
		if scene != null and scene.is_node_ready():
			break
	request_autoplay()


## Parse the --nmg-timeout option value. Returns {valid, seconds, label, error}.
static func parse_timeout_option(has_opt: bool, raw_value: String) -> Dictionary:
	if not has_opt:
		return {"valid": true, "seconds": -1.0, "label": "", "error": ""}
	var trimmed: String = raw_value.strip_edges()
	var parsed: float = trimmed.to_float() if trimmed.is_valid_float() else -1.0
	if not is_finite(parsed) or parsed <= 0.0:
		return {
			"valid": false,
			"seconds": -1.0,
			"label": trimmed,
			"error": (
				"NmgLaunch: invalid --nmg-timeout value '%s'; expected a positive number of seconds."
				% raw_value
			),
		}
	return {"valid": true, "seconds": parsed, "label": trimmed, "error": ""}


func _init_timeout() -> void:
	var result: Dictionary = parse_timeout_option(
		has_option("nmg-timeout"), get_option("nmg-timeout", "")
	)
	_timeout_invalid = not bool(result["valid"])
	_timeout_error = str(result["error"])
	_timeout_seconds = float(result["seconds"])
	_timeout_label = str(result["label"])
	if _timeout_seconds > 0.0:
		_timeout_deadline_ms = _clock_ms() + int(round(_timeout_seconds * 1000.0))
	else:
		_timeout_deadline_ms = -1


func _clock_ms() -> int:
	if _clock_override.is_valid():
		return int(_clock_override.call())
	return Time.get_ticks_msec()


func _timeout_message() -> String:
	return (
		"NmgLaunch: the run passed its --nmg-timeout limit of %s s and was stopped" % _timeout_label
	)


func _watch_timeout() -> void:
	var tree: SceneTree = get_tree()
	while tree != null and not _quit_started:
		var remaining_ms: int = _timeout_deadline_ms - _clock_ms()
		if remaining_ms <= 0:
			await _trigger_timeout()
			return
		var wait_s: float = maxf(remaining_ms / 1000.0, 0.01)
		await tree.create_timer(wait_s, true, false, true).timeout


func _trigger_timeout() -> void:
	if _quit_started:
		return
	_report_error(_timeout_message())
	await _shutdown(TIMEOUT_EXIT_CODE)


func _start_watchdog() -> void:
	if not _watchdog_enabled or OS.has_feature("web") or _watchdog_thread != null:
		return
	_watchdog_mutex = Mutex.new()
	_watchdog_state = {
		"cancelled": false,
		"kill_at_ms": _timeout_deadline_ms + WATCHDOG_GRACE_MS,
		"message": _timeout_message(),
	}
	var mutex: Mutex = _watchdog_mutex
	var state: Dictionary = _watchdog_state
	_watchdog_thread = Thread.new()
	_watchdog_thread.start(_watchdog_loop.bind(mutex, state))


func _cancel_watchdog() -> void:
	if _watchdog_mutex == null or _watchdog_state.is_empty():
		return
	_watchdog_mutex.lock()
	_watchdog_state["cancelled"] = true
	_watchdog_mutex.unlock()


func _stop_watchdog() -> void:
	_cancel_watchdog()
	if _watchdog_thread != null:
		if _watchdog_thread.is_started():
			_watchdog_thread.wait_to_finish()
		_watchdog_thread = null
	_watchdog_mutex = null
	_watchdog_state = {}


static func _watchdog_loop(mutex: Mutex, state: Dictionary) -> void:
	var kill_at_ms: int = int(state["kill_at_ms"])
	var message: String = str(state["message"])
	while true:
		mutex.lock()
		var cancelled: bool = bool(state["cancelled"])
		mutex.unlock()
		if cancelled:
			return
		if Time.get_ticks_msec() >= kill_at_ms:
			printerr("ERROR: " + message)
			OS.kill(OS.get_process_id())
			return
		OS.delay_msec(WATCHDOG_POLL_MS)


func _take_shot() -> void:
	var path: String = get_option("nmg-shot")
	await get_tree().create_timer(get_option("nmg-shot-after", "0").to_float(), true).timeout
	if _quit_started:
		return
	await RenderingServer.frame_post_draw
	if _quit_started:
		return
	_captured_image = _capture_image()
	await _finish_shot(path, _captured_image)


func _capture_image() -> Image:
	if _capture_override.is_valid():
		return _capture_override.call() as Image
	var texture: ViewportTexture = get_viewport().get_texture()
	return null if texture == null else texture.get_image()


func _start_event_shot_timeout() -> void:
	var delay: float = get_option("nmg-shot-after", "0").to_float()
	await get_tree().create_timer(delay, true).timeout
	if _quit_started or _all_event_shots_captured():
		return
	_shot_timed_out = true
	var missing: PackedStringArray = _missing_event_shots()
	_report_error("NmgLaunch: timed out waiting for shots: %s" % ", ".join(missing))
	await _shutdown(1)


func _missing_event_shots() -> PackedStringArray:
	var missing: PackedStringArray = PackedStringArray()
	for target: String in _shot_targets:
		if not _shot_captured.has(target):
			missing.append(target)
	return missing


func _all_event_shots_captured() -> bool:
	if _shot_targets.is_empty():
		return false
	return _missing_event_shots().is_empty()


func _schedule_event_capture() -> void:
	if _capture_loop_running:
		return
	_capture_loop_running = true
	while not _pending_event_shots.is_empty() and not _quit_started:
		await _wait_next_frame()
		if _quit_started:
			break
		var batch: Array[Dictionary] = _pending_event_shots.duplicate()
		_pending_event_shots.clear()
		_captured_image = _capture_image()
		for item: Dictionary in batch:
			var target_path: String = str(item["path"])
			var key: String = str(item["key"])
			if not _save_image(target_path, _captured_image):
				_captured_image = null
				_capture_loop_running = false
				await _shutdown(1)
				return
			_shot_captured[key] = true
		_captured_image = null
		if _all_event_shots_captured():
			_capture_loop_running = false
			await _shutdown(0)
			return
	_capture_loop_running = false


func _wait_next_frame() -> void:
	if _frame_wait_override.is_valid():
		await _frame_wait_override.call()
		return
	await RenderingServer.frame_post_draw


func _save_image(path: String, image: Image) -> bool:
	var error: Error = FAILED if image == null else image.save_png(path)
	if error == OK:
		return true
	_report_error("NmgLaunch: could not save the screenshot to %s (error %d)" % [path, error])
	return false


func _report_error(message: String) -> void:
	if _error_override.is_valid():
		_error_override.call(message)
	else:
		push_error(message)


func _finish_shot(path: String, image: Image) -> void:
	_captured_image = image
	if _save_image(path, image):
		await _shutdown(0)
		return
	await _shutdown(1)


## Clean shutdown sequence shared by every quit NmgLaunch performs.
func _shutdown(exit_code: int) -> void:
	if _quit_started:
		return
	_quit_started = true
	_cancel_watchdog()
	about_to_quit.emit(exit_code)
	var tree: SceneTree = get_tree()
	if tree != null and tree.root != null:
		tree.root.propagate_notification(NOTIFICATION_WM_CLOSE_REQUEST)
	_captured_image = null
	if tree != null:
		var scene: Node = tree.current_scene
		if (
			scene != null
			and is_instance_valid(scene)
			and scene != self
			and not scene.is_ancestor_of(self)
		):
			tree.current_scene = null
			if scene.get_parent() != null:
				scene.get_parent().remove_child(scene)
			scene.free()
		await tree.process_frame
		await tree.create_timer(SHUTDOWN_DRAIN_S, true, false, true).timeout
		await tree.process_frame
	if _quit_override.is_valid():
		_quit_override.call(exit_code)
		return
	if tree != null:
		tree.quit.call_deferred(exit_code)
