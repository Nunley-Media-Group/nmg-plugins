extends SceneTree
## Headless check that --nmg-timeout's desktop watchdog stops a blocked main thread (#334 AC5).

const NmgLaunchScript: GDScript = preload("res://addons/nmg_game_dev/nmg_launch.gd")


func _initialize() -> void:
	var launch: Node = NmgLaunchScript.new()
	launch.configure(PackedStringArray(["--nmg-timeout=0.3"]), "")
	root.add_child(launch)
	# Let _ready() start the watchdog thread, then block the main thread well past the grace period.
	await process_frame
	await process_frame
	OS.delay_msec(10000)
	print("UNEXPECTED: main thread unblocked without watchdog terminating process")
	quit(0)
