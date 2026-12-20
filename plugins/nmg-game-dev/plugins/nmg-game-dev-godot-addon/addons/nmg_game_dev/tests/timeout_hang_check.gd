extends SceneTree
## Headless check that --nmg-timeout stops a scene that never quits with exit code 124 (#334).

const NmgLaunchScript: GDScript = preload("res://addons/nmg_game_dev/nmg_launch.gd")


func _initialize() -> void:
	var launch: Node = NmgLaunchScript.new()
	launch.configure(PackedStringArray(["--nmg-timeout=0.3"]), "")
	root.add_child(launch)
	var scene: Node = Node.new()
	scene.name = "NeverQuitsScene"
	root.add_child(scene)
	current_scene = scene
