class_name NmgArmIkModifier
extends SkeletonModifier3D
## Two-bone arm IK modifier that distributes forearm twist smoothly along lowerarm (#395).
##
## Uses singularity-free swing-twist quaternion decomposition (q = q_swing * q_twist) around the
## forearm bone's longitudinal axis so large wrist rolls (e.g. 60-90 deg grips) avoid candy-wrapper
## pinching while preserving exact hand position and orientation in skeleton/world space.

@export var upperarm_bone: String = "upperarm_l"
@export var lowerarm_bone: String = "lowerarm_l"
@export var hand_bone: String = "hand_l"
@export_range(0.0, 1.0, 0.01) var twist_ratio: float = 0.6
@export var target_node_path: NodePath = NodePath("")
@export var use_target_transform: bool = false
@export var target_transform: Transform3D = Transform3D.IDENTITY
@export var pole_direction: Vector3 = Vector3.BACK

const _EPS: float = 1e-6


## Decompose q around twist_axis so q == swing * twist (shortest-arc twist in [-PI, PI]).
static func decompose_swing_twist(q: Quaternion, twist_axis: Vector3) -> Dictionary:
	var q_n: Quaternion = q.normalized()
	if q_n.w < 0.0:
		q_n = Quaternion(-q_n.x, -q_n.y, -q_n.z, -q_n.w)
	var axis_len_sq: float = twist_axis.length_squared()
	if axis_len_sq < 1e-12:
		return {"swing": q_n, "twist": Quaternion.IDENTITY, "twist_angle": 0.0}
	var axis_n: Vector3 = twist_axis / sqrt(axis_len_sq)
	var q_vec: Vector3 = Vector3(q_n.x, q_n.y, q_n.z)
	var proj: Vector3 = axis_n * q_vec.dot(axis_n)
	var twist: Quaternion = Quaternion(proj.x, proj.y, proj.z, q_n.w)
	if twist.length_squared() < 1e-12:
		twist = Quaternion.IDENTITY
	else:
		twist = twist.normalized()
	var swing: Quaternion = (q_n * twist.inverse()).normalized()
	var t_vec: Vector3 = Vector3(twist.x, twist.y, twist.z)
	var twist_angle: float = 2.0 * atan2(t_vec.dot(axis_n), twist.w)
	return {"swing": swing, "twist": twist, "twist_angle": twist_angle}


## Split a hand rotation delta in lowerarm space into a lowerarm twist share and hand residual.
static func distribute_forearm_twist(
	hand_local_delta: Quaternion,
	twist_axis: Vector3,
	ratio: float
) -> Dictionary:
	var axis_len_sq: float = twist_axis.length_squared()
	if axis_len_sq < 1e-12:
		return {
			"lower_twist": Quaternion.IDENTITY,
			"hand_residual": hand_local_delta.normalized(),
			"lower_angle": 0.0,
			"hand_angle": 0.0,
		}
	var axis_n: Vector3 = twist_axis / sqrt(axis_len_sq)
	var clamped_ratio: float = clampf(ratio, 0.0, 1.0)
	var parts: Dictionary = decompose_swing_twist(hand_local_delta, axis_n)
	var total_angle: float = float(parts["twist_angle"])
	var lower_angle: float = total_angle * clamped_ratio
	var hand_angle: float = total_angle - lower_angle
	var lower_twist: Quaternion = Quaternion(axis_n, lower_angle).normalized()
	var hand_residual: Quaternion = (lower_twist.inverse() * hand_local_delta).normalized()
	return {
		"lower_twist": lower_twist,
		"hand_residual": hand_residual,
		"lower_angle": lower_angle,
		"hand_angle": hand_angle,
	}


## Solve an elbow position in skeleton space for a two-bone chain with pole hint.
static func solve_two_bone_elbow(
	shoulder: Vector3,
	target: Vector3,
	len_upper: float,
	len_lower: float,
	pole_hint: Vector3
) -> Vector3:
	var to_target: Vector3 = target - shoulder
	var raw_dist: float = to_target.length()
	var min_reach: float = absf(len_upper - len_lower) + _EPS
	var max_reach: float = maxf(min_reach, (len_upper + len_lower) - _EPS)
	var dist: float = clampf(raw_dist, min_reach, max_reach)
	var dir: Vector3 = to_target / raw_dist if raw_dist > _EPS else Vector3.RIGHT
	var cos_angle: float = (
		(len_upper * len_upper + dist * dist - len_lower * len_lower)
		/ (2.0 * len_upper * dist)
	)
	cos_angle = clampf(cos_angle, -1.0, 1.0)
	var along: float = len_upper * cos_angle
	var height: float = sqrt(maxf(0.0, len_upper * len_upper - along * along))
	var bend: Vector3 = pole_hint - dir * pole_hint.dot(dir)
	if bend.length_squared() < 1e-10:
		var fallback: Vector3 = Vector3.BACK if absf(dir.dot(Vector3.BACK)) < 0.9 else Vector3.UP
		bend = fallback - dir * fallback.dot(dir)
	bend = bend.normalized()
	return shoulder + dir * along + bend * height


func _process_modification_with_delta(_delta: float) -> void:
	var skeleton: Skeleton3D = get_skeleton()
	if skeleton == null:
		return
	var target_val: Variant = _resolve_target_global()
	if target_val == null:
		return
	apply_to_skeleton(skeleton, target_val as Transform3D)


func _resolve_target_global() -> Variant:
	if use_target_transform:
		return target_transform
	if not target_node_path.is_empty():
		var node: Node = get_node_or_null(target_node_path)
		if node is Node3D:
			return (node as Node3D).global_transform
	return null


## Apply two-bone arm IK and forearm roll distribution to skeleton toward target_global.
func apply_to_skeleton(skeleton: Skeleton3D, target_global: Transform3D) -> bool:
	var idx_u: int = skeleton.find_bone(upperarm_bone)
	var idx_l: int = skeleton.find_bone(lowerarm_bone)
	var idx_h: int = skeleton.find_bone(hand_bone)
	if idx_u < 0 or idx_l < 0 or idx_h < 0:
		return false

	var skel_tf: Transform3D = (
		skeleton.global_transform if skeleton.is_inside_tree() else skeleton.transform
	)
	var target_skel: Transform3D = skel_tf.affine_inverse() * target_global
	var rest_u: Transform3D = skeleton.get_bone_rest(idx_u)
	var rest_l: Transform3D = skeleton.get_bone_rest(idx_l)
	var rest_h: Transform3D = skeleton.get_bone_rest(idx_h)

	var parent_u: int = skeleton.get_bone_parent(idx_u)
	var parent_u_skel: Transform3D = (
		skeleton.get_bone_global_pose(parent_u) if parent_u >= 0 else Transform3D.IDENTITY
	)
	var base_u_origin: Vector3 = (parent_u_skel * rest_u).origin
	var len_u: float = maxf(rest_l.origin.length(), _EPS)
	var len_l: float = maxf(rest_h.origin.length(), _EPS)

	var elbow_pos: Vector3 = solve_two_bone_elbow(
		base_u_origin, target_skel.origin, len_u, len_l, pole_direction
	)

	var rest_u_skel: Transform3D = skeleton.get_bone_global_rest(idx_u)
	var rest_l_skel: Transform3D = skeleton.get_bone_global_rest(idx_l)
	var rest_h_skel: Transform3D = skeleton.get_bone_global_rest(idx_h)

	var u_rest_dir: Vector3 = (rest_l_skel.origin - rest_u_skel.origin).normalized()
	var u_aim_dir: Vector3 = (elbow_pos - base_u_origin).normalized()
	var u_aim_q: Quaternion = (
		_arc_quat(u_rest_dir, u_aim_dir) * rest_u_skel.basis.get_rotation_quaternion()
	).normalized()
	var u_pose_q: Quaternion = (
		parent_u_skel.basis.get_rotation_quaternion().inverse() * u_aim_q
	).normalized()
	skeleton.set_bone_pose_position(idx_u, rest_u.origin)
	skeleton.set_bone_pose_rotation(idx_u, u_pose_q)

	var u_skel_q: Quaternion = (
		parent_u_skel.basis.get_rotation_quaternion() * u_pose_q
	).normalized()
	var l_origin: Vector3 = base_u_origin + u_skel_q * rest_l.origin
	var l_rest_dir: Vector3 = (rest_h_skel.origin - rest_l_skel.origin).normalized()
	var l_aim_dir: Vector3 = (target_skel.origin - l_origin).normalized()
	var l_base_skel_q: Quaternion = (
		_arc_quat(l_rest_dir, l_aim_dir) * rest_l_skel.basis.get_rotation_quaternion()
	).normalized()

	var target_q: Quaternion = target_skel.basis.get_rotation_quaternion().normalized()
	var hand_rel_q: Quaternion = (l_base_skel_q.inverse() * target_q).normalized()
	var rest_hand_rel_q: Quaternion = (
		rest_l_skel.basis.get_rotation_quaternion().inverse()
		* rest_h_skel.basis.get_rotation_quaternion()
	).normalized()
	var hand_delta_q: Quaternion = (hand_rel_q * rest_hand_rel_q.inverse()).normalized()
	var twist_axis: Vector3 = (
		rest_h.origin.normalized() if rest_h.origin.length_squared() > 1e-8 else Vector3.UP
	)
	var dist_result: Dictionary = distribute_forearm_twist(hand_delta_q, twist_axis, twist_ratio)
	var lower_twist: Quaternion = dist_result["lower_twist"] as Quaternion

	var l_final_skel_q: Quaternion = (l_base_skel_q * lower_twist).normalized()
	var l_pose_q: Quaternion = (u_skel_q.inverse() * l_final_skel_q).normalized()
	var h_pose_q: Quaternion = (lower_twist.inverse() * hand_rel_q).normalized()
	skeleton.set_bone_pose_position(idx_l, rest_l.origin)
	skeleton.set_bone_pose_rotation(idx_l, l_pose_q)
	skeleton.set_bone_pose_position(idx_h, rest_h.origin)
	skeleton.set_bone_pose_rotation(idx_h, h_pose_q)
	return true


static func _arc_quat(from_dir: Vector3, to_dir: Vector3) -> Quaternion:
	var f: Vector3 = from_dir.normalized()
	var t: Vector3 = to_dir.normalized()
	var dot_val: float = clampf(f.dot(t), -1.0, 1.0)
	if dot_val > 1.0 - _EPS:
		return Quaternion.IDENTITY
	if dot_val < -1.0 + _EPS:
		var ortho: Vector3 = f.cross(Vector3.UP)
		if ortho.length_squared() < _EPS:
			ortho = f.cross(Vector3.RIGHT)
		return Quaternion(ortho.normalized(), PI)
	return Quaternion(f, t).normalized()
