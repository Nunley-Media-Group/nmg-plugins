extends Node
## NmgLaunch autoload: launch options, the autoplay signal, the test save folder, and the in-game
## screenshot (#251, #331). It has no per-frame hook.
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
## makes save_dir() return a test folder; --nmg-shot=<path> with --nmg-shot-after=<seconds> saves
## the root viewport as a PNG and runs the clean shutdown sequence below before quitting.
##
## Shot shutdown sequence (in exact order):
##   1. Emit about_to_quit(exit_code) once (0 after a saved PNG, 1 after a failed save).
##   2. Propagate NOTIFICATION_WM_CLOSE_REQUEST through the scene tree.
##   3. Release any screenshot Image held by NmgLaunch.
##   4. Free the current scene (running every node's _exit_tree).
##   5. Wait for at least one processed frame (works while the tree is paused).
##   6. Quit via a deferred get_tree().quit(exit_code), even if auto_accept_quit is off.
##
## Cleanup done in an about_to_quit handler must finish without awaiting past the next frame.
## Runs without --nmg-shot never emit about_to_quit, send a close request, free a scene, or quit.

signal autoplay_requested

## Emitted once before a shot run quits, carrying the exit code (0 saved PNG, 1 failed save).
## Handlers must finish without awaiting past the next processed frame.
signal about_to_quit(exit_code: int)

const TEST_SAVE_DIR: String = "user://nmg-test/"
const DEFAULT_SAVE_DIR: String = "user://"
const AUTOPLAY_WAIT_FRAMES: int = 600
## Brief pause after freeing the current scene so Godot's audio thread drains stopped playbacks
## before quit() (prevents AudioStreamPlaybackWAV / AudioStreamWAV leaks under Dummy audio).
const SHUTDOWN_DRAIN_S: float = 0.2

var _options: Dictionary = {}
var _configured: bool = false
var _autoplay_sent: bool = false
var _quit_started: bool = false
var _captured_image: Image = null
## Optional test seam replacing get_tree().quit(exit_code).
var _quit_override: Callable = Callable()
## Optional test seam replacing viewport capture in _take_shot().
var _capture_override: Callable = Callable()
## Optional test seam replacing push_error when a shot save fails.
var _error_override: Callable = Callable()


## Read the launch options, unless configure() already set them before the node entered the tree.
func _ready() -> void:
	if not _configured:
		configure(OS.get_cmdline_user_args(), _web_hash())
	if has_option("nmg-shot"):
		_take_shot()
	if has_option("nmg-autoplay"):
		_autoplay_when_scene_ready()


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


func _take_shot() -> void:
	var path: String = get_option("nmg-shot")
	await get_tree().create_timer(get_option("nmg-shot-after", "0").to_float(), true).timeout
	await RenderingServer.frame_post_draw
	_captured_image = _capture_image()
	await _finish_shot(path, _captured_image)


func _capture_image() -> Image:
	if _capture_override.is_valid():
		return _capture_override.call() as Image
	var texture: ViewportTexture = get_viewport().get_texture()
	return null if texture == null else texture.get_image()


func _finish_shot(path: String, image: Image) -> void:
	_captured_image = image
	var error: Error = FAILED if image == null else image.save_png(path)
	if error == OK:
		await _shutdown(0)
		return
	var message: String = "NmgLaunch: could not save the screenshot to %s (error %d)" % [path, error]
	if _error_override.is_valid():
		_error_override.call(message)
	else:
		push_error(message)
	await _shutdown(1)


## Clean shutdown sequence shared by every quit NmgLaunch performs for a shot run.
func _shutdown(exit_code: int) -> void:
	if _quit_started:
		return
	_quit_started = true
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
		await tree.create_timer(SHUTDOWN_DRAIN_S, true).timeout
		await tree.process_frame
	if _quit_override.is_valid():
		_quit_override.call(exit_code)
		return
	if tree != null:
		tree.quit.call_deferred(exit_code)
