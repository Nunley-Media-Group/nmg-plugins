extends "res://addons/nmg_game_dev/tests/nmg_test_case.gd"
## Headless tests for NmgArmIkModifier swing-twist math and Skeleton3D application (#395 AC5).

const ArmIkModifier: GDScript = preload("res://addons/nmg_game_dev/nmg_arm_ik_modifier.gd")


func _angle_between(a: Quaternion, b: Quaternion) -> float:
	var dot_abs: float = clampf(absf(a.normalized().dot(b.normalized())), 0.0, 1.0)
	return 2.0 * acos(dot_abs)


func _build_arm_skeleton(side: String, side_sign: float) -> Skeleton3D:
	var skel: Skeleton3D = Skeleton3D.new()
	skel.add_bone("upperarm_%s" % side)
	skel.add_bone("lowerarm_%s" % side)
	skel.add_bone("hand_%s" % side)
	skel.set_bone_parent(1, 0)
	skel.set_bone_parent(2, 1)
	# Rest arm points outward along +/-X with bone local +Y aligned along the limb axis.
	var basis_side: Basis = Basis(Vector3.BACK, -PI * 0.5 if side_sign > 0.0 else PI * 0.5)
	skel.set_bone_rest(0, Transform3D(basis_side, Vector3(0.18 * side_sign, 1.4, 0.0)))
	skel.set_bone_rest(1, Transform3D(Basis.IDENTITY, Vector3(0.0, 0.30, 0.0)))
	skel.set_bone_rest(2, Transform3D(Basis.IDENTITY, Vector3(0.0, 0.28, 0.0)))
	skel.reset_bone_poses()
	return skel


func test_decompose_swing_twist_reconstructs_and_reads_angle() -> void:
	var axis: Vector3 = Vector3.UP
	for deg: float in [-180.0, -150.0, -90.0, -60.0, 0.0, 60.0, 90.0, 150.0, 180.0]:
		var rad: float = deg_to_rad(deg)
		var twist_only: Quaternion = Quaternion(axis, rad)
		var parts: Dictionary = ArmIkModifier.decompose_swing_twist(twist_only, axis)
		var rebuilt: Quaternion = (parts["swing"] as Quaternion) * (parts["twist"] as Quaternion)
		check(
			_angle_between(rebuilt, twist_only) < 1e-4,
			"swing*twist must reconstruct %s deg" % str(deg)
		)
		check(
			absf(absf(float(parts["twist_angle"])) - absf(rad)) < 1e-4
			if absf(deg) == 180.0
			else absf(float(parts["twist_angle"]) - rad) < 1e-4,
			"twist_angle mismatch at %s deg: got %s" % [str(deg), str(parts["twist_angle"])]
		)


func test_distribute_forearm_twist_splits_combined_rotation() -> void:
	var axis: Vector3 = Vector3.UP
	var swing: Quaternion = Quaternion(Vector3.RIGHT, deg_to_rad(18.0))
	var twist: Quaternion = Quaternion(axis, deg_to_rad(90.0))
	var delta: Quaternion = (swing * twist).normalized()
	var split: Dictionary = ArmIkModifier.distribute_forearm_twist(delta, axis, 0.6)
	var lower_angle: float = float(split["lower_angle"])
	var hand_angle: float = float(split["hand_angle"])
	check(
		absf(rad_to_deg(lower_angle) - 54.0) < 0.05,
		"expected 54 deg on lowerarm, got %s" % str(rad_to_deg(lower_angle))
	)
	check(
		absf(rad_to_deg(hand_angle) - 36.0) < 0.05,
		"expected 36 deg residual on hand, got %s" % str(rad_to_deg(hand_angle))
	)
	var recomposed: Quaternion = (
		(split["lower_twist"] as Quaternion) * (split["hand_residual"] as Quaternion)
	).normalized()
	check(_angle_between(recomposed, delta) < 1e-4, "recomposed twist must preserve delta")


func _mount(node: Node) -> SceneTree:
	var tree: SceneTree = Engine.get_main_loop() as SceneTree
	tree.root.add_child(node)
	return tree


func _unmount(node: Node) -> void:
	if node.get_parent() != null:
		node.get_parent().remove_child(node)
	node.free()


func _hand_skel_transform(skel: Skeleton3D) -> Transform3D:
	return skel.get_bone_pose(0) * skel.get_bone_pose(1) * skel.get_bone_pose(2)


func test_apply_preserves_hand_pose_and_distributes_roll_left_and_right() -> void:
	var cases: Array[Array] = [["l", 1.0, 75.0], ["r", -1.0, -75.0]]
	for entry: Array in cases:
		var side: String = str(entry[0])
		var side_sign: float = float(entry[1])
		var roll_deg: float = float(entry[2])
		var skel: Skeleton3D = _build_arm_skeleton(side, side_sign)
		var mod: SkeletonModifier3D = ArmIkModifier.new()
		mod.set("upperarm_bone", "upperarm_%s" % side)
		mod.set("lowerarm_bone", "lowerarm_%s" % side)
		mod.set("hand_bone", "hand_%s" % side)
		mod.set("twist_ratio", 0.6)
		skel.add_child(mod)
		var tree: SceneTree = _mount(skel)

		var target_pos: Vector3 = Vector3(0.45 * side_sign, 1.25, -0.35)
		var rest_h: Transform3D = skel.get_bone_global_rest(2)
		var roll_rad: float = deg_to_rad(roll_deg)
		var target_dir: Vector3 = (target_pos - skel.get_bone_global_rest(0).origin).normalized()
		var rest_dir: Vector3 = (rest_h.origin - skel.get_bone_global_rest(0).origin).normalized()
		var reach_q: Quaternion = Quaternion(rest_dir, target_dir).normalized()
		var base_target_q: Quaternion = (
			reach_q * rest_h.basis.get_rotation_quaternion()
		).normalized()
		var roll_world: Quaternion = Quaternion(target_dir, roll_rad)
		var target_q: Quaternion = (roll_world * base_target_q).normalized()
		var target_tf: Transform3D = Transform3D(Basis(target_q), target_pos)

		var captured: Dictionary = {"called": false}
		mod.modification_processed.connect(func() -> void:
			captured["called"] = true
			captured["hand_tf"] = _hand_skel_transform(skel)
			captured["lower_pose"] = skel.get_bone_pose_rotation(1)
			captured["hand_pose"] = skel.get_bone_pose_rotation(2)
		)
		mod.set("use_target_transform", true)
		mod.set("target_transform", target_tf)
		await tree.process_frame
		check(bool(captured["called"]), "modification_processed must fire for side %s" % side)

		var hand_global: Transform3D = captured["hand_tf"] as Transform3D
		var pos_err: float = hand_global.origin.distance_to(target_pos)
		var rot_err: float = _angle_between(hand_global.basis.get_rotation_quaternion(), target_q)
		check(
			pos_err < 0.002,
			"hand_%s position error %.5f m exceeds 2 mm" % [side, pos_err]
		)
		check(
			rad_to_deg(rot_err) < 0.1,
			"hand_%s rotation error %.4f deg exceeds 0.1 deg" % [side, rad_to_deg(rot_err)]
		)

		var lower_pose: Quaternion = captured["lower_pose"] as Quaternion
		var lower_parts: Dictionary = ArmIkModifier.decompose_swing_twist(lower_pose, Vector3.UP)
		var lower_twist_deg: float = absf(rad_to_deg(float(lower_parts["twist_angle"])))
		check(
			lower_twist_deg > 10.0,
			"lowerarm_%s must absorb part of the wrist roll (got %.2f deg)" % [side, lower_twist_deg]
		)
		var hand_pose: Quaternion = captured["hand_pose"] as Quaternion
		var hand_parts: Dictionary = ArmIkModifier.decompose_swing_twist(hand_pose, Vector3.UP)
		var hand_twist_deg: float = absf(rad_to_deg(float(hand_parts["twist_angle"])))
		check(
			hand_twist_deg < absf(roll_deg),
			"hand_%s twist (%.2f deg) must be less than unsplit roll (%.2f deg)" % [
				side, hand_twist_deg, absf(roll_deg)
			]
		)
		_unmount(skel)


func test_distribute_forearm_twist_handles_zero_axis_and_ratio_bounds() -> void:
	var q: Quaternion = Quaternion(Vector3.UP, deg_to_rad(80.0))
	var zero_axis: Dictionary = ArmIkModifier.distribute_forearm_twist(q, Vector3.ZERO, 0.6)
	check(
		absf(float(zero_axis["lower_angle"])) < 1e-6,
		"zero twist axis must produce zero lowerarm angle"
	)
	var none: Dictionary = ArmIkModifier.distribute_forearm_twist(q, Vector3.UP, 0.0)
	check(absf(float(none["lower_angle"])) < 1e-5, "ratio 0.0 must leave twist off lowerarm")
	var full: Dictionary = ArmIkModifier.distribute_forearm_twist(q, Vector3.UP, 1.0)
	check(
		absf(rad_to_deg(float(full["lower_angle"])) - 80.0) < 0.05,
		"ratio 1.0 must place full twist on lowerarm"
	)


func test_missing_bones_returns_false_without_error() -> void:
	var skel: Skeleton3D = Skeleton3D.new()
	var mod: SkeletonModifier3D = ArmIkModifier.new()
	var ok: bool = bool(mod.call("apply_to_skeleton", skel, Transform3D.IDENTITY))
	check(not ok, "missing bones must return false")
	mod.free()
	skel.free()


func test_unresolved_target_node_path_does_not_move_pose() -> void:
	var skel: Skeleton3D = _build_arm_skeleton("l", 1.0)
	var mod: SkeletonModifier3D = ArmIkModifier.new()
	mod.set("target_node_path", NodePath("MissingTarget"))
	var before: Transform3D = _hand_skel_transform(skel)
	var captured: Dictionary = {"called": false, "hand_tf": before}
	mod.modification_processed.connect(func() -> void:
		captured["called"] = true
		captured["hand_tf"] = _hand_skel_transform(skel)
	)
	skel.add_child(mod)
	var tree: SceneTree = _mount(skel)
	await tree.process_frame
	check(bool(captured["called"]), "modification_processed must fire")
	var after: Transform3D = captured["hand_tf"] as Transform3D
	check(
		before.origin.distance_to(after.origin) < 1e-6,
		"unresolved target_node_path must leave hand pose unchanged"
	)
	_unmount(skel)


func test_process_modification_uses_target_transform() -> void:
	var skel: Skeleton3D = _build_arm_skeleton("r", -1.0)
	var mod: SkeletonModifier3D = ArmIkModifier.new()
	mod.set("upperarm_bone", "upperarm_r")
	mod.set("lowerarm_bone", "lowerarm_r")
	mod.set("hand_bone", "hand_r")
	var target_pos: Vector3 = Vector3(-0.45, 1.25, -0.35)
	var target_tf: Transform3D = Transform3D(Basis.IDENTITY, target_pos)
	var captured: Dictionary = {"called": false}
	mod.modification_processed.connect(func() -> void:
		captured["called"] = true
		captured["hand_pos"] = _hand_skel_transform(skel).origin
	)
	mod.set("use_target_transform", true)
	mod.set("target_transform", target_tf)
	skel.add_child(mod)
	var tree: SceneTree = _mount(skel)
	await tree.process_frame
	check(bool(captured["called"]), "modification_processed must fire")
	var hand_pos: Vector3 = captured["hand_pos"] as Vector3
	check(
		hand_pos.distance_to(target_pos) < 0.002,
		"use_target_transform must move hand_r to target (err %.5f m)" % hand_pos.distance_to(
			target_pos
		)
	)
	_unmount(skel)
