extends "res://addons/nmg_game_dev/tests/nmg_test_case.gd"
## NmgMissionDefinition: the exported fields /design writes into game/missions/<Name>.tres.

const MissionScript: GDScript = preload("res://addons/nmg_game_dev/nmg_mission_definition.gd")


func test_defaults() -> void:
	var mission: Resource = MissionScript.new()
	check_eq(mission.get("mission_name"), "", "mission_name")
	check_eq(mission.get("act"), 0, "act")
	check_eq(mission.get("region"), &"", "region")
	check_eq((mission.get("depends_on") as Array).size(), 0, "depends_on")
	check_eq(mission.get("design_doc_path"), "", "design_doc_path")
	check_eq(mission.get("runtime_scene"), "", "runtime_scene")
	check_eq(mission.get("runtime"), null, "runtime")
	check_eq((mission.get("rewards") as Array).size(), 0, "rewards")


func test_fields_are_exported_for_storage() -> void:
	var expected: Dictionary = {
		"mission_name": TYPE_STRING,
		"act": TYPE_INT,
		"region": TYPE_STRING_NAME,
		"depends_on": TYPE_ARRAY,
		"design_doc_path": TYPE_STRING,
		"runtime_scene": TYPE_STRING,
		"runtime": TYPE_OBJECT,
		"rewards": TYPE_ARRAY,
	}
	var found: Dictionary = {}
	for property: Dictionary in MissionScript.new().get_property_list():
		if expected.has(property["name"]):
			check(
				(int(property["usage"]) & PROPERTY_USAGE_STORAGE) != 0,
				"%s is not stored" % property["name"],
			)
			check(
				(int(property["usage"]) & PROPERTY_USAGE_EDITOR) != 0,
				"%s is not shown in the editor" % property["name"],
			)
			check_eq(int(property["type"]), expected[property["name"]], "%s type" % property["name"])
			found[property["name"]] = true
	check_eq(found.size(), expected.size(), "exported field count")


func test_depends_on_is_typed_string_names() -> void:
	var mission: Resource = MissionScript.new()
	var depends: Array = mission.get("depends_on")
	check(depends.is_typed(), "depends_on is not a typed array")
	check_eq(depends.get_typed_builtin(), TYPE_STRING_NAME, "depends_on element type")


func test_rewards_is_typed_resources() -> void:
	var mission: Resource = MissionScript.new()
	var rewards: Array = mission.get("rewards")
	check(rewards.is_typed(), "rewards is not a typed array")
	check_eq(rewards.get_typed_builtin(), TYPE_OBJECT, "rewards element type")
	check_eq(rewards.get_typed_class_name(), &"Resource", "rewards class name")


func test_round_trips_through_a_tres() -> void:
	var mission: Resource = MissionScript.new()
	mission.set("mission_name", "Opening")
	mission.set("act", 1)
	mission.set("region", &"Harbor")
	var depends: Array[StringName] = [&"Prologue"]
	mission.set("depends_on", depends)
	mission.set("design_doc_path", "docs/design/missions/opening.md")
	mission.set("runtime_scene", "res://missions/opening.tscn")
	var runtime_res: Resource = Resource.new()
	runtime_res.resource_name = "OpeningRuntime"
	mission.set("runtime", runtime_res)
	var reward_res: Resource = Resource.new()
	reward_res.resource_name = "GoldReward"
	var rewards: Array[Resource] = [reward_res]
	mission.set("rewards", rewards)
	var path: String = "user://nmg_mission_round_trip.tres"
	check_eq(ResourceSaver.save(mission, path), OK, "save")
	var loaded: Resource = ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE)
	check(loaded != null, "the saved mission did not load")
	if loaded != null:
		check_eq(loaded.get("mission_name"), "Opening", "mission_name")
		check_eq(loaded.get("act"), 1, "act")
		check_eq(loaded.get("region"), &"Harbor", "region")
		check_eq(loaded.get("depends_on"), depends, "depends_on")
		check_eq(loaded.get("design_doc_path"), "docs/design/missions/opening.md", "design_doc_path")
		check_eq(loaded.get("runtime_scene"), "res://missions/opening.tscn", "runtime_scene")
		var loaded_runtime: Resource = loaded.get("runtime")
		check(loaded_runtime != null, "runtime did not round-trip")
		if loaded_runtime != null:
			check_eq(loaded_runtime.resource_name, "OpeningRuntime", "runtime resource_name")
		var loaded_rewards: Array = loaded.get("rewards")
		check_eq(loaded_rewards.size(), 1, "rewards size")
		if loaded_rewards.size() == 1:
			check_eq((loaded_rewards[0] as Resource).resource_name, "GoldReward", "reward name")
	DirAccess.remove_absolute(ProjectSettings.globalize_path(path))


func test_loads_v040_mission_tres_with_five_fields() -> void:
	var path: String = "user://nmg_mission_v040.tres"
	var legacy: String = (
		'[gd_resource type="Resource" script_class="NmgMissionDefinition" format=3]\n\n'
		+ '[ext_resource type="Script" path="res://addons/nmg_game_dev/nmg_mission_definition.gd" '
		+ 'id="1_script"]\n\n'
		+ "[resource]\n"
		+ 'script = ExtResource("1_script")\n'
		+ 'mission_name = "Legacy"\n'
		+ "act = 3\n"
		+ 'region = &"OldTown"\n'
		+ 'depends_on = Array[StringName]([&"Intro"])\n'
		+ 'design_doc_path = "docs/design/missions/legacy.md"\n'
	)
	var writer: FileAccess = FileAccess.open(path, FileAccess.WRITE)
	writer.store_string(legacy)
	writer.close()
	var loaded: Resource = ResourceLoader.load(path, "", ResourceLoader.CACHE_MODE_IGNORE)
	check(loaded != null, "legacy mission failed to load")
	if loaded != null:
		check_eq(loaded.get("mission_name"), "Legacy", "mission_name")
		check_eq(loaded.get("act"), 3, "act")
		check_eq(loaded.get("region"), &"OldTown", "region")
		check_eq(loaded.get("depends_on"), [&"Intro"], "depends_on")
		check_eq(loaded.get("design_doc_path"), "docs/design/missions/legacy.md", "design_doc_path")
		check_eq(loaded.get("runtime_scene"), "", "default runtime_scene")
		check_eq(loaded.get("runtime"), null, "default runtime")
		check_eq((loaded.get("rewards") as Array).size(), 0, "default rewards")
	DirAccess.remove_absolute(ProjectSettings.globalize_path(path))


func test_subclass_round_trips_base_and_child_fields() -> void:
	var script_path: String = "user://nmg_mission_subclass.gd"
	var res_path: String = "user://nmg_mission_subclass.tres"
	var code: String = (
		'extends "res://addons/nmg_game_dev/nmg_mission_definition.gd"\n'
		+ '@export var quest_id: String = ""\n'
	)
	var writer: FileAccess = FileAccess.open(script_path, FileAccess.WRITE)
	writer.store_string(code)
	writer.close()
	var sub_script: GDScript = ResourceLoader.load(script_path, "", ResourceLoader.CACHE_MODE_IGNORE)
	check(sub_script != null, "subclass script failed to load")
	if sub_script != null:
		var mission: Resource = sub_script.new()
		mission.set("mission_name", "SubQuest")
		mission.set("runtime_scene", "res://missions/sub.tscn")
		var runtime_res: Resource = Resource.new()
		runtime_res.resource_name = "SubRuntime"
		mission.set("runtime", runtime_res)
		var reward_res: Resource = Resource.new()
		reward_res.resource_name = "SubReward"
		var rewards: Array[Resource] = [reward_res]
		mission.set("rewards", rewards)
		mission.set("quest_id", "q_sub_01")
		check_eq(ResourceSaver.save(mission, res_path), OK, "save subclass")
		var loaded: Resource = ResourceLoader.load(res_path, "", ResourceLoader.CACHE_MODE_IGNORE)
		check(loaded != null, "subclass mission did not load")
		if loaded != null:
			check_eq(loaded.get("mission_name"), "SubQuest", "base mission_name")
			check_eq(loaded.get("runtime_scene"), "res://missions/sub.tscn", "base runtime_scene")
			check_eq((loaded.get("runtime") as Resource).resource_name, "SubRuntime", "base runtime")
			check_eq(
				((loaded.get("rewards") as Array)[0] as Resource).resource_name,
				"SubReward",
				"base reward",
			)
			check_eq(loaded.get("quest_id"), "q_sub_01", "child quest_id")
	DirAccess.remove_absolute(ProjectSettings.globalize_path(res_path))
	DirAccess.remove_absolute(ProjectSettings.globalize_path(script_path))
