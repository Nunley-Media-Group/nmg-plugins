# Headless import probe for one finalized variant (#249 FR1).
#
# Run as: godot --headless --path <project> -s <this script> -- <params.json>
# Params: {"glb": "res://assets/<Category>/<Name>/<Variant>/<Name>.glb"}
# Prints exactly one line:
#   NMG_RESULT {"meshes": [{"name", "tris", "material_slots", "bounds": {"min", "max"},
#                           "materials": [{"surface", "name", "ao_enabled", "textures": {slot: res_path}}]}],
#               "collision": [{"mesh", "body_type", "shape_type"}]}
# tris is the sum over surfaces of index count / 3 (vertex count / 3 without indices). bounds is
# each mesh's AABB transformed into the scene root's space, in metres. collision lists every
# CollisionShape3D under a CollisionObject3D, naming the owning MeshInstance3D (or "" if none),
# the body class, and the shape class ("null" if unset).
extends SceneTree


func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	if args.is_empty():
		push_error("probe_asset.gd needs the params JSON path after --")
		quit(1)
		return
	var params: Variant = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	if not params is Dictionary:
		push_error("probe_asset.gd could not read params from %s" % args[0])
		quit(1)
		return
	var scene := load(String(params["glb"])) as PackedScene
	if scene == null:
		push_error("probe_asset.gd could not load %s" % params["glb"])
		quit(1)
		return
	var root := scene.instantiate()
	var meshes: Array = []
	var collision: Array = []
	for child in root.get_children():
		_walk(child, Transform3D.IDENTITY, meshes, collision)
	root.free()
	print("NMG_RESULT " + JSON.stringify({"meshes": meshes, "collision": collision}))
	quit(0)


func _walk(node: Node, parent_xform: Transform3D, meshes: Array, collision: Array) -> void:
	var xform := parent_xform
	if node is Node3D:
		xform = parent_xform * (node as Node3D).transform
	if node is MeshInstance3D and (node as MeshInstance3D).mesh != null:
		var mesh := (node as MeshInstance3D).mesh
		var box: AABB = xform * mesh.get_aabb()
		meshes.append({
			"name": String(node.name),
			"tris": _triangles(mesh),
			"material_slots": mesh.get_surface_count(),
			"bounds": {
				"min": [box.position.x, box.position.y, box.position.z],
				"max": [box.end.x, box.end.y, box.end.z],
			},
			"materials": _materials(mesh),
		})
		for child in node.get_children():
			if child is CollisionObject3D:
				_collect_shapes(child, String(node.name), collision)
	elif node is CollisionObject3D:
		var parent := node.get_parent()
		if not (parent is MeshInstance3D and (parent as MeshInstance3D).mesh != null):
			_collect_shapes(node, "", collision)
	for child in node.get_children():
		_walk(child, xform, meshes, collision)


func _collect_shapes(body: Node, owner_mesh: String, collision: Array) -> void:
	for child in body.get_children():
		if child is CollisionShape3D:
			var shape := (child as CollisionShape3D).shape
			var shape_type := shape.get_class() if shape != null else "null"
			collision.append({
				"mesh": owner_mesh,
				"body_type": body.get_class(),
				"shape_type": shape_type,
			})


func _materials(mesh: Mesh) -> Array:
	var result: Array = []
	for surface in mesh.get_surface_count():
		var mat := mesh.surface_get_material(surface)
		var mat_name := mat.resource_name if mat != null else ""
		var textures := {}
		var ao_enabled := false
		if mat is BaseMaterial3D:
			var std := mat as BaseMaterial3D
			ao_enabled = std.ao_enabled
			_record_texture(textures, "albedo", std.albedo_texture)
			_record_texture(textures, "normal", std.normal_texture)
			_record_texture(textures, "roughness", std.roughness_texture)
			_record_texture(textures, "metallic", std.metallic_texture)
			_record_texture(textures, "ao", std.ao_texture)
			_record_texture(textures, "orm", std.orm_texture)
		result.append({
			"surface": surface,
			"name": mat_name,
			"ao_enabled": ao_enabled,
			"textures": textures,
		})
	return result


func _record_texture(out: Dictionary, slot: String, tex: Texture2D) -> void:
	if tex != null:
		out[slot] = tex.resource_path


func _triangles(mesh: Mesh) -> int:
	var total := 0
	for surface in mesh.get_surface_count():
		var arrays := mesh.surface_get_arrays(surface)
		var indices: Variant = arrays[Mesh.ARRAY_INDEX]
		if indices != null and (indices as PackedInt32Array).size() > 0:
			total += (indices as PackedInt32Array).size() / 3
		else:
			total += (arrays[Mesh.ARRAY_VERTEX] as PackedVector3Array).size() / 3
	return total
