extends SceneTree
## Headless leak check for NmgLaunch's shot shutdown sequence (#331 AC1, FR8).
##
## Builds a live current_scene containing a running Timer, a running Tween, a playing
## AudioStreamPlayer (not NmgAudio, so this check is independent of #325), and a node holding a
## loaded Resource, then ends the run through NmgLaunch._shutdown(0). scripts/run-godot-tests.sh
## fails if the process exits non-zero or prints any "leaked at exit" or "still in use at exit"
## warning.

const NmgLaunchScript: GDScript = preload("res://addons/nmg_game_dev/nmg_launch.gd")


class ResourceHolder:
	extends Node3D
	var held: Resource = null


func _initialize() -> void:
	var launch: Node = NmgLaunchScript.new()
	launch.name = "NmgLaunchShotCheck"
	launch.configure(PackedStringArray(["--nmg-shot=user://leak_check.png"]), "")
	root.add_child(launch)

	var scene: Node3D = Node3D.new()
	scene.name = "LiveShotScene"

	var timer: Timer = Timer.new()
	timer.wait_time = 10.0
	timer.one_shot = false
	scene.add_child(timer)

	var holder: ResourceHolder = ResourceHolder.new()
	holder.held = load("res://Crate.glb")
	scene.add_child(holder)

	var player: AudioStreamPlayer = AudioStreamPlayer.new()
	player.stream = load("res://Beep.wav") as AudioStream
	scene.add_child(player)

	root.add_child(scene)
	current_scene = scene

	# Wait one frame so scene enters the tree before starting Timer and AudioStreamPlayer.
	await process_frame
	timer.start()
	player.play()
	var tween: Tween = scene.create_tween()
	tween.tween_property(holder, "position:x", 5.0, 10.0)

	await process_frame
	await launch.call("_shutdown", 0)
