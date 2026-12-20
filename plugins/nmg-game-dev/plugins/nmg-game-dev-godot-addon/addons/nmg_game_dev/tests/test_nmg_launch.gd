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


func _make_test_image() -> Image:
	return Image.create(2, 2, false, Image.FORMAT_RGBA8)


func test_shot_output_path_derivation() -> void:
	check_eq(
		NmgLaunchScript.shot_output_path("build/shots/ride.png", "rider_thrown", 1),
		"build/shots/ride.png",
		"single selected name uses base path",
	)
	check_eq(
		NmgLaunchScript.shot_output_path("build/shots/ride.png", "", 1),
		"build/shots/ride.png",
		"any mode uses base path",
	)
	check_eq(
		NmgLaunchScript.shot_output_path("build/shots/ride.png", "rider_thrown", 2),
		"build/shots/ride-rider_thrown.png",
		"multiple names append -name before extension",
	)
	check_eq(
		NmgLaunchScript.shot_output_path("ride.png", "impact_word", 2),
		"ride-impact_word.png",
		"bare file path works for multiple names",
	)


func test_request_shot_single_selected_and_unselected_names() -> void:
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var shot_path: String = "user://nmg_event_single.png"
	DirAccess.remove_absolute(shot_path)
	var launch: Node = _launch(
		PackedStringArray(
			["--nmg-shot=" + shot_path, "--nmg-shot-on=rider_thrown", "--nmg-shot-after=5"]
		),
		"",
	)
	var quit_codes: Array[int] = []
	launch.set("_capture_override", _make_test_image)
	launch.set("_frame_wait_override", func() -> void: await tree.process_frame)
	launch.set("_quit_override", func(code: int) -> void: quit_codes.append(code))
	tree.root.add_child(launch)

	check_eq(launch.call("request_shot", "impact_word"), false, "unselected name ignored")
	check_eq(FileAccess.file_exists(shot_path), false, "no PNG written for unselected name")
	check_eq(quit_codes.size(), 0, "does not quit for unselected name")
	check_eq(launch.call("request_shot", "rider_thrown"), true, "selected name accepted")
	check_eq(launch.call("request_shot", "rider_thrown"), false, "repeat request ignored")

	await launch.about_to_quit
	await tree.process_frame
	await tree.process_frame
	await tree.create_timer(0.25, true).timeout
	check(FileAccess.file_exists(shot_path), "selected PNG written to base path")
	check_eq(quit_codes, [0], "quits 0 once selected shot saved")

	tree.root.remove_child(launch)
	launch.free()
	DirAccess.remove_absolute(shot_path)


func test_request_shot_multiple_names_same_frame_and_serial_saves() -> void:
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var base: String = "user://nmg_event_multi.png"
	var first_out: String = "user://nmg_event_multi-rider_thrown.png"
	var second_out: String = "user://nmg_event_multi-impact_word.png"
	DirAccess.remove_absolute(first_out)
	DirAccess.remove_absolute(second_out)
	var launch: Node = _launch(
		PackedStringArray(
			["--nmg-shot=" + base, "--nmg-shot-on=rider_thrown,impact_word", "--nmg-shot-after=5"]
		),
		"",
	)
	var capture_count: Array[int] = [0]
	var quit_codes: Array[int] = []
	launch.set(
		"_capture_override",
		func() -> Image:
			capture_count[0] += 1
			return _make_test_image()
	)
	launch.set("_frame_wait_override", func() -> void: await tree.process_frame)
	launch.set("_quit_override", func(code: int) -> void: quit_codes.append(code))
	tree.root.add_child(launch)

	# Both requested before the next frame draw -> one capture written to both derived paths.
	check_eq(launch.call("request_shot", "rider_thrown"), true, "first shot accepted")
	check_eq(launch.call("request_shot", "impact_word"), true, "second shot accepted")
	check_eq(launch.call("request_shot", "rider_thrown"), false, "duplicate ignored")

	await launch.about_to_quit
	await tree.create_timer(0.25, true).timeout
	check_eq(capture_count[0], 1, "one drawn frame captured for concurrent requests")
	check(FileAccess.file_exists(first_out), "first derived PNG written")
	check(FileAccess.file_exists(second_out), "second derived PNG written")
	check_eq(quit_codes, [0], "quits 0 after all selected shots saved")

	tree.root.remove_child(launch)
	launch.free()
	DirAccess.remove_absolute(first_out)
	DirAccess.remove_absolute(second_out)


func test_request_shot_any_mode_captures_first_request() -> void:
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var shot_path: String = "user://nmg_event_any.png"
	DirAccess.remove_absolute(shot_path)
	var launch: Node = _launch(
		PackedStringArray(
			["--nmg-shot=" + shot_path, "--nmg-shot-on=any", "--nmg-shot-after=5"]
		),
		"",
	)
	var quit_codes: Array[int] = []
	launch.set("_capture_override", _make_test_image)
	launch.set("_frame_wait_override", func() -> void: await tree.process_frame)
	launch.set("_quit_override", func(code: int) -> void: quit_codes.append(code))
	tree.root.add_child(launch)

	check_eq(launch.call("request_shot"), true, "unnamed request accepted in any mode")
	check_eq(launch.call("request_shot", "other"), false, "second request ignored in any mode")

	await launch.about_to_quit
	await tree.create_timer(0.25, true).timeout
	check(FileAccess.file_exists(shot_path), "any mode saves to base path")
	check_eq(quit_codes, [0], "any mode quits 0")

	tree.root.remove_child(launch)
	launch.free()
	DirAccess.remove_absolute(shot_path)


func test_request_shot_noop_without_shot_and_in_timed_mode() -> void:
	var plain: Node = _launch(PackedStringArray(), "")
	check_eq(plain.call("request_shot"), false, "no-op without --nmg-shot (unnamed)")
	check_eq(plain.call("request_shot", "hit"), false, "no-op without --nmg-shot (named)")
	plain.free()

	var timed: Node = _launch(PackedStringArray(["--nmg-shot=user://unused.png"]), "")
	check_eq(timed.call("request_shot", "hit"), false, "ignored in timed mode")
	timed.free()


func test_event_shot_timeout_reports_missing_and_keeps_saved_png() -> void:
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var base: String = "user://nmg_event_timeout.png"
	var got_out: String = "user://nmg_event_timeout-first.png"
	var miss_out: String = "user://nmg_event_timeout-second.png"
	DirAccess.remove_absolute(got_out)
	DirAccess.remove_absolute(miss_out)
	var launch: Node = _launch(
		PackedStringArray(
			["--nmg-shot=" + base, "--nmg-shot-on=first,second", "--nmg-shot-after=0.1"]
		),
		"",
	)
	var errors: Array[String] = []
	var quit_codes: Array[int] = []
	launch.set("_capture_override", _make_test_image)
	launch.set("_frame_wait_override", func() -> void: await tree.process_frame)
	launch.set("_error_override", func(msg: String) -> void: errors.append(msg))
	launch.set("_quit_override", func(code: int) -> void: quit_codes.append(code))
	tree.root.add_child(launch)

	check_eq(launch.call("request_shot", "first"), true, "first shot accepted before timeout")
	await launch.about_to_quit
	await tree.create_timer(0.25, true).timeout
	check(FileAccess.file_exists(got_out), "captured PNG stays on disk after timeout")
	check_eq(FileAccess.file_exists(miss_out), false, "no fallback PNG for missing shot")
	check_eq(errors.size(), 1, "timeout reports one error")
	if errors.size() == 1:
		check(errors[0].contains("second"), "timeout error names missing shot")
		check(not errors[0].contains("first"), "timeout error excludes captured shot")
	check_eq(quit_codes, [1], "timeout quits with 1")

	tree.root.remove_child(launch)
	launch.free()
	DirAccess.remove_absolute(got_out)


func test_event_shot_on_reads_from_web_hash() -> void:
	var launch: Node = _launch(
		PackedStringArray(),
		"#nmg-shot=user://hash.png&nmg-shot-on=thrown,impact",
	)
	check_eq(launch.get("_shot_mode"), "event", "web hash switches to event mode")
	check_eq(launch.get("_shot_targets"), ["thrown", "impact"], "web hash parses shot names")
	launch.free()


func test_timeout_option_parsing_valid_invalid_and_web_hash() -> void:
	# Absent: disabled and valid.
	var absent: Dictionary = NmgLaunchScript.parse_timeout_option(false, "")
	check_eq(bool(absent["valid"]), true, "absent option valid")
	check_eq(float(absent["seconds"]), -1.0, "absent option disables limit")

	# Valid positive integer and decimal values.
	for ok_val: String in ["30", "2.5", "0.25", " 10 "]:
		var res: Dictionary = NmgLaunchScript.parse_timeout_option(true, ok_val)
		check_eq(bool(res["valid"]), true, "valid timeout %s" % ok_val)
		check(float(res["seconds"]) > 0.0, "positive seconds for %s" % ok_val)

	# Invalid values: bare flag ("true"), empty, non-number, zero, negative.
	for bad_val: String in ["true", "", "abc", "0", "0.0", "-3", "nan", "inf"]:
		var res: Dictionary = NmgLaunchScript.parse_timeout_option(true, bad_val)
		check_eq(bool(res["valid"]), false, "invalid timeout %s" % bad_val)
		var msg: String = str(res["error"])
		check(msg.contains("--nmg-timeout"), "error names option for %s" % bad_val)
		if not bad_val.is_empty():
			check(msg.contains(bad_val), "error names value for %s" % bad_val)

	# CLI and web hash agree; hash wins when both are present.
	var from_cli: Node = _launch(PackedStringArray(["--nmg-timeout=30"]), "")
	var from_hash: Node = _launch(PackedStringArray(), "#nmg-timeout=30")
	var hash_wins: Node = _launch(PackedStringArray(["--nmg-timeout=30"]), "#nmg-timeout=5")
	check_eq(float(from_cli.get("_timeout_seconds")), 30.0, "cli parses 30")
	check_eq(float(from_hash.get("_timeout_seconds")), 30.0, "hash parses 30")
	check_eq(float(hash_wins.get("_timeout_seconds")), 5.0, "hash wins over cli")
	from_cli.free()
	from_hash.free()
	hash_wins.free()


func test_invalid_timeout_fails_immediately_with_exit_code_1() -> void:
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var launch: Node = _launch(PackedStringArray(["--nmg-timeout"]), "")
	launch.set("_watchdog_enabled", false)
	var errors: Array[String] = []
	var codes: Array[int] = []
	launch.connect("about_to_quit", func(code: int) -> void: codes.append(code))
	launch.set("_error_override", func(msg: String) -> void: errors.append(msg))
	launch.set("_quit_override", func(code: int) -> void: codes.append(code))
	tree.root.add_child(launch)
	await tree.create_timer(0.25, true).timeout
	check_eq(errors.size(), 1, "invalid value reports one error")
	if errors.size() == 1:
		check(errors[0].contains("--nmg-timeout"), "error names --nmg-timeout")
		check(errors[0].contains("true"), "error names bare flag value")
	check_eq(codes, [1, 1], "emits about_to_quit(1) and quits 1")
	tree.root.remove_child(launch)
	launch.free()


func test_timeout_triggers_shutdown_124_and_ignores_pause_and_time_scale() -> void:
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var orig_paused: bool = tree.paused
	var orig_scale: float = Engine.time_scale
	var now: Array[int] = [1000]
	var launch: Node = NmgLaunchScript.new()
	launch.set("_watchdog_enabled", false)
	launch.set("_clock_override", func() -> int: return now[0])
	launch.configure(PackedStringArray(["--nmg-timeout=30"]), "")
	var errors: Array[String] = []
	var events: Array[String] = []
	launch.set("_error_override", func(msg: String) -> void: errors.append(msg))
	launch.set("_quit_override", func(code: int) -> void: events.append("quit:%d" % code))
	launch.connect(
		"about_to_quit",
		func(code: int) -> void: events.append("about_to_quit:%d" % code)
	)
	var scene: ShutdownProbeScene = ShutdownProbeScene.new()
	scene.log = events
	tree.root.add_child(launch)
	tree.root.add_child(scene)
	tree.current_scene = scene

	# Pause tree and freeze time_scale: clock before deadline does not quit.
	tree.paused = true
	Engine.time_scale = 0.0
	now[0] = 30999
	await tree.process_frame
	check_eq(errors.size(), 0, "no timeout before wall-clock deadline")
	check_eq(events.size(), 0, "no shutdown before wall-clock deadline")

	# Advance fake wall clock past deadline with paused tree and time_scale = 0.0.
	now[0] = 31000
	await launch.call("_trigger_timeout")
	check_eq(errors.size(), 1, "one timeout error logged")
	if errors.size() == 1:
		check(errors[0].contains("--nmg-timeout"), "timeout error names option")
		check(errors[0].contains("30"), "timeout error names limit")
	check_eq(
		events,
		["about_to_quit:124", "close_request", "exit_tree", "quit:124"],
		"timeout uses full shutdown sequence with exit code 124",
	)

	tree.paused = orig_paused
	Engine.time_scale = orig_scale
	tree.root.remove_child(launch)
	launch.free()


func test_timeout_and_shot_end_once_whichever_comes_first() -> void:
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	var shot_path: String = "user://nmg_timeout_race.png"
	DirAccess.remove_absolute(shot_path)

	# Case 1: timeout fires first -> shot request is ignored, exits 124 once, no PNG written.
	var first_timeout: Node = NmgLaunchScript.new()
	first_timeout.set("_watchdog_enabled", false)
	first_timeout.configure(
		PackedStringArray(
			["--nmg-shot=" + shot_path, "--nmg-shot-on=hit", "--nmg-shot-after=5", "--nmg-timeout=1"]
		),
		"",
	)
	var t_errors: Array[String] = []
	var t_codes: Array[int] = []
	first_timeout.connect("about_to_quit", func(code: int) -> void: t_codes.append(code))
	first_timeout.set("_error_override", func(msg: String) -> void: t_errors.append(msg))
	first_timeout.set("_quit_override", func(code: int) -> void: t_codes.append(code))
	tree.root.add_child(first_timeout)
	await first_timeout.call("_trigger_timeout")
	check_eq(first_timeout.call("request_shot", "hit"), false, "shot ignored after timeout")
	check_eq(FileAccess.file_exists(shot_path), false, "no PNG after timeout")
	check_eq(t_codes, [124, 124], "single quit 124 when timeout wins")
	check_eq(t_errors.size(), 1, "timeout error emitted once")
	tree.root.remove_child(first_timeout)
	first_timeout.free()

	# Case 2: shot finishes first -> later timeout does nothing, exits 0 once, no timeout error.
	var first_shot: Node = NmgLaunchScript.new()
	first_shot.set("_watchdog_enabled", false)
	first_shot.configure(
		PackedStringArray(
			["--nmg-shot=" + shot_path, "--nmg-shot-on=hit", "--nmg-shot-after=5", "--nmg-timeout=10"]
		),
		"",
	)
	var s_errors: Array[String] = []
	var s_codes: Array[int] = []
	first_shot.connect("about_to_quit", func(code: int) -> void: s_codes.append(code))
	first_shot.set("_capture_override", _make_test_image)
	first_shot.set("_frame_wait_override", func() -> void: await tree.process_frame)
	first_shot.set("_error_override", func(msg: String) -> void: s_errors.append(msg))
	first_shot.set("_quit_override", func(code: int) -> void: s_codes.append(code))
	tree.root.add_child(first_shot)
	check_eq(first_shot.call("request_shot", "hit"), true, "shot accepted before timeout")
	await first_shot.about_to_quit
	await tree.create_timer(0.25, true).timeout
	await first_shot.call("_trigger_timeout")
	check_eq(s_codes, [0, 0], "single quit 0 when shot wins")
	check_eq(s_errors.size(), 0, "no timeout error when shot wins")
	check(FileAccess.file_exists(shot_path), "PNG saved when shot wins")
	tree.root.remove_child(first_shot)
	first_shot.free()
	DirAccess.remove_absolute(shot_path)
