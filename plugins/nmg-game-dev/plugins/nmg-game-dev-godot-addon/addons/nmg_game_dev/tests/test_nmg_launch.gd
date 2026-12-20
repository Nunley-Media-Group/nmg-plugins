extends "res://addons/nmg_game_dev/tests/nmg_test_case.gd"
## NmgLaunch: option parsing on the command line and the web hash, defaults, the single autoplay
## emission, the autoplay emission reaching a main scene that connects in its own _ready, and the
## test save folder (#251 AC1, AC2, AC7).

const NmgLaunchScript: GDScript = preload("res://addons/nmg_game_dev/nmg_launch.gd")
const AutoplaySceneScript: GDScript = preload(
	"res://addons/nmg_game_dev/tests/nmg_autoplay_scene.gd"
)
const AUTOPLAY_TEST_FRAMES: int = 5

var emissions: int = 0


func _launch(user_args: PackedStringArray, url_hash: String) -> Node:
	var launch: Node = NmgLaunchScript.new()
	launch.configure(user_args, url_hash)
	return launch


func _count_emission() -> void:
	emissions += 1


func test_cmdline_options() -> void:
	var launch: Node = _launch(PackedStringArray(["--hour=12", "--at=Forest"]), "")
	check_eq(launch.get_option("hour", ""), "12", "cmdline hour")
	check_eq(launch.get_option("at", ""), "Forest", "cmdline at")
	check(launch.has_option("hour") and launch.has_option("at"), "cmdline options are present")
	launch.free()


func test_web_hash_options() -> void:
	var launch: Node = _launch(PackedStringArray(), "#hour=12&at=Forest")
	check_eq(launch.get_option("hour", ""), "12", "hash hour")
	check_eq(launch.get_option("at", ""), "Forest", "hash at")
	check(launch.has_option("hour") and launch.has_option("at"), "hash options are present")
	launch.free()


func test_flag_reads_true() -> void:
	var from_args: Node = _launch(PackedStringArray(["--nmg-autoplay"]), "")
	check_eq(from_args.get_option("nmg-autoplay", ""), "true", "cmdline flag reads true")
	from_args.free()
	var from_hash: Node = _launch(PackedStringArray(), "#nmg-autoplay")
	check_eq(from_hash.get_option("nmg-autoplay", ""), "true", "hash flag reads true")
	from_hash.free()


func test_absent_option_returns_default() -> void:
	var launch: Node = _launch(PackedStringArray(["--hour=12"]), "#at=Forest")
	check_eq(launch.get_option("missing", "Town"), "Town", "absent option returns the default")
	check_eq(launch.get_option("missing", ""), "", "absent option returns an empty default")
	check(not launch.has_option("missing"), "absent option is not present")
	launch.free()


func test_hash_wins_over_command_line() -> void:
	var launch: Node = _launch(PackedStringArray(["--at=Town"]), "#at=Forest")
	check_eq(launch.get_option("at", ""), "Forest", "the hash wins on a repeated name")
	launch.free()


func test_non_option_arguments_are_ignored() -> void:
	var launch: Node = _launch(PackedStringArray(["hour=12"]), "")
	check(not launch.has_option("hour"), "an argument without -- is not an option")
	launch.free()


func test_autoplay_emits_once() -> void:
	var launch: Node = _launch(PackedStringArray(["--nmg-autoplay"]), "")
	emissions = 0
	launch.connect("autoplay_requested", _count_emission)
	launch.request_autoplay()
	launch.request_autoplay()
	check_eq(emissions, 1, "autoplay_requested emitted once")
	launch.free()


## The launch node's _ready runs while the main scene is already current but before the main
## scene's _ready, as for the NmgLaunch autoload. The emission must still reach the main scene's
## handler, exactly once.
func test_autoplay_reaches_a_scene_that_connects_in_ready() -> void:
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var scene: Node = AutoplaySceneScript.new()
	var launch: Node = _launch(PackedStringArray(["--nmg-autoplay"]), "")
	scene.set("launch", launch)
	scene.add_child(launch)
	tree.root.add_child(scene)
	check_eq(scene.get("received"), 0, "autoplay_requested not emitted before a frame passes")
	for _frame: int in AUTOPLAY_TEST_FRAMES:
		await tree.process_frame
	check_eq(scene.get("received"), 1, "the main scene received autoplay_requested once")
	tree.current_scene = null
	scene.free()


func test_save_dir_with_test_saves() -> void:
	var launch: Node = _launch(PackedStringArray(["--nmg-test-saves"]), "")
	check_eq(launch.save_dir(), "user://nmg-test/", "test save folder")
	check(DirAccess.dir_exists_absolute("user://nmg-test/"), "test save folder exists")
	launch.free()


func test_save_dir_default() -> void:
	var launch: Node = _launch(PackedStringArray(), "")
	check_eq(launch.save_dir(), "user://", "default save folder")
	launch.free()


class ShutdownProbeScene:
	extends Node
	var log: Array[String] = []
	var accept_close: bool = true

	func _notification(what: int) -> void:
		if what == NOTIFICATION_WM_CLOSE_REQUEST:
			log.append("close_request")

	func _exit_tree() -> void:
		log.append("exit_tree")


func test_shutdown_orders_hook_close_scene_free_frame_and_quit() -> void:
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var launch: Node = _launch(PackedStringArray(["--nmg-shot=user://unused.png"]), "")
	var scene: ShutdownProbeScene = ShutdownProbeScene.new()
	var events: Array[String] = []
	var quit_codes: Array[int] = []
	scene.log = events
	launch.connect(
		"about_to_quit",
		func(code: int) -> void: events.append("about_to_quit:%d" % code)
	)
	var frame_at_exit: Array[int] = [0]
	var frame_at_quit: Array[int] = [0]
	launch.set(
		"_quit_override",
		func(code: int) -> void:
			frame_at_quit[0] = Engine.get_process_frames()
			quit_codes.append(code)
			events.append("quit:%d" % code)
	)
	tree.root.add_child(launch)
	tree.root.add_child(scene)
	tree.current_scene = scene
	frame_at_exit[0] = Engine.get_process_frames()

	await launch.call("_shutdown", 0)
	check_eq(
		events,
		["about_to_quit:0", "close_request", "exit_tree", "quit:0"],
		"exact shutdown order",
	)
	check_eq(quit_codes, [0], "quit called once with exit code 0")
	check(frame_at_quit[0] > frame_at_exit[0], "at least one frame processed before quit")
	check_eq(tree.current_scene, null, "current_scene cleared")

	tree.root.remove_child(launch)
	launch.free()


func test_shutdown_exit_code_1_and_idempotent() -> void:
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var launch: Node = _launch(PackedStringArray(["--nmg-shot=user://unused.png"]), "")
	var scene: ShutdownProbeScene = ShutdownProbeScene.new()
	var events: Array[String] = []
	scene.log = events
	launch.connect(
		"about_to_quit",
		func(code: int) -> void: events.append("about_to_quit:%d" % code)
	)
	launch.set(
		"_quit_override",
		func(code: int) -> void: events.append("quit:%d" % code)
	)
	tree.root.add_child(launch)
	tree.root.add_child(scene)
	tree.current_scene = scene

	await launch.call("_shutdown", 1)
	await launch.call("_shutdown", 0)
	check_eq(
		events,
		["about_to_quit:1", "close_request", "exit_tree", "quit:1"],
		"second shutdown is ignored and exit code 1 preserved",
	)

	tree.root.remove_child(launch)
	launch.free()


func test_finish_shot_handles_saved_png_and_failed_save() -> void:
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var shot_path: String = "user://nmg_launch_shot_test.png"
	DirAccess.remove_absolute(shot_path)

	# Saved PNG -> exit code 0, no error.
	var ok_launch: Node = _launch(PackedStringArray(["--nmg-shot=" + shot_path]), "")
	var ok_codes: Array[int] = []
	ok_launch.connect("about_to_quit", func(code: int) -> void: ok_codes.append(code))
	ok_launch.set("_quit_override", func(code: int) -> void: ok_codes.append(code))
	tree.root.add_child(ok_launch)
	var image: Image = Image.create(2, 2, false, Image.FORMAT_RGBA8)
	await ok_launch.call("_finish_shot", shot_path, image)
	check_eq(ok_codes, [0, 0], "saved PNG emits and quits with 0")
	check(FileAccess.file_exists(shot_path), "shot PNG written")
	check_eq(ok_launch.get("_captured_image"), null, "captured image released")
	tree.root.remove_child(ok_launch)
	ok_launch.free()
	DirAccess.remove_absolute(shot_path)

	# Failed save (null image) -> reports error, emits and quits with 1.
	var fail_launch: Node = _launch(PackedStringArray(["--nmg-shot=" + shot_path]), "")
	var fail_codes: Array[int] = []
	var errors: Array[String] = []
	fail_launch.connect("about_to_quit", func(code: int) -> void: fail_codes.append(code))
	fail_launch.set("_quit_override", func(code: int) -> void: fail_codes.append(code))
	fail_launch.set("_error_override", func(message: String) -> void: errors.append(message))
	tree.root.add_child(fail_launch)
	await fail_launch.call("_finish_shot", shot_path, null)
	check_eq(fail_codes, [1, 1], "failed save emits and quits with 1")
	check_eq(errors.size(), 1, "failed save reports one error")
	if errors.size() == 1:
		check(errors[0].contains("NmgLaunch:"), "error names NmgLaunch")
		check(errors[0].contains(shot_path), "error names shot path")
	tree.root.remove_child(fail_launch)
	fail_launch.free()


func test_shutdown_completes_when_paused_without_scene_or_auto_accept() -> void:
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var orig_paused: bool = tree.paused
	var orig_accept: bool = tree.auto_accept_quit
	tree.paused = true
	tree.auto_accept_quit = false
	tree.current_scene = null

	var launch: Node = _launch(PackedStringArray(["--nmg-shot=user://unused.png"]), "")
	var quit_codes: Array[int] = []
	launch.set("_quit_override", func(code: int) -> void: quit_codes.append(code))
	tree.root.add_child(launch)

	await launch.call("_shutdown", 0)
	check_eq(quit_codes, [0], "completes when paused, no scene, no listeners, no auto_accept")

	tree.root.remove_child(launch)
	launch.free()
	tree.paused = orig_paused
	tree.auto_accept_quit = orig_accept


func test_no_shot_flag_never_runs_shutdown() -> void:
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var launch: Node = _launch(PackedStringArray(), "")
	var scene: ShutdownProbeScene = ShutdownProbeScene.new()
	var events: Array[String] = []
	scene.log = events
	launch.connect(
		"about_to_quit",
		func(code: int) -> void: events.append("about_to_quit:%d" % code)
	)
	launch.set("_quit_override", func(code: int) -> void: events.append("quit:%d" % code))
	tree.root.add_child(launch)
	tree.root.add_child(scene)
	tree.current_scene = scene

	await tree.process_frame
	await tree.process_frame
	check_eq(events.size(), 0, "no shutdown signal, close request, exit, or quit without flag")
	check_eq(tree.current_scene, scene, "current_scene untouched without --nmg-shot")

	tree.current_scene = null
	tree.root.remove_child(scene)
	scene.free()
	tree.root.remove_child(launch)
	launch.free()
