extends "res://addons/nmg_game_dev/tests/nmg_test_case.gd"
## NmgAudio (#237, #323, #324, #325, #326): public surface, missing-sound single warning, music
## repeat/crossfade/loop/stinger duck, volumes persistence, region music and set_region, timed
## crossfade, Master/Music/SFX bus routing, node-following sfx, caller-owned looping players,
## stream_for, current_music, stop_all, and exit cleanup.

const NmgAudioScript: GDScript = preload("res://addons/nmg_game_dev/audio/nmg_audio.gd")
const NmgAudioTableScript: GDScript = preload("res://addons/nmg_game_dev/audio/nmg_audio_table.gd")
## Only the volume tests save here, and each removes the file before and after it runs, because
## user:// persists between runs. Other tests use UNSAVED_SETTINGS_PATH, which is never written,
## so a saved volume from an earlier run cannot change their levels.
const SETTINGS_PATH: String = "user://nmg_audio_test_volumes.cfg"
const UNSAVED_SETTINGS_PATH: String = "user://nmg_audio_test_unsaved.cfg"
## How long a real-playback test waits for a 0.2 s sound to end.
const REAL_END_TIMEOUT_S: float = 3.0
const METHODS: PackedStringArray = [
	"sfx",
	"sfx_on",
	"loop_player",
	"stream_for",
	"current_music",
	"ui",
	"music",
	"stinger",
	"region_music",
	"set_region",
	"set_volumes",
	"stop_all",
]


func _tree() -> SceneTree:
	return Engine.get_main_loop() as SceneTree


## Save a short silent 16-bit WAV under user:// and return its path.
func _save_wav(sound_name: String) -> String:
	var stream: AudioStreamWAV = AudioStreamWAV.new()
	stream.format = AudioStreamWAV.FORMAT_16_BITS
	stream.mix_rate = 22050
	var data: PackedByteArray = PackedByteArray()
	data.resize(4410)
	stream.data = data
	var path: String = "user://nmg_audio_test_%s.tres" % sound_name
	check_eq(ResourceSaver.save(stream, path), OK, "save %s" % path)
	return path


func _table(sounds: Dictionary, themes: Dictionary = {}) -> Resource:
	var table: Resource = NmgAudioTableScript.new()
	table.set("sounds", sounds)
	table.set("themes", themes)
	return table


## An NmgAudio with no crossfade, not yet in the tree.
func _audio(table: Resource, settings: String = UNSAVED_SETTINGS_PATH) -> Node:
	var audio: Node = NmgAudioScript.new()
	audio.set("table", table)
	audio.set("crossfade_seconds", 0.0)
	audio.set("settings_path", settings)
	return audio


## Wait frames until done returns true, or REAL_END_TIMEOUT_S passes.
func _until(done: Callable) -> void:
	var deadline: int = Time.get_ticks_msec() + int(REAL_END_TIMEOUT_S * 1000.0)
	while not done.call() and Time.get_ticks_msec() < deadline:
		await _tree().process_frame


## Add audio under the tree root and wait a frame, so it is inside the tree and its _ready has run.
func _add(audio: Node) -> Node:
	_tree().root.add_child(audio)
	await _tree().process_frame
	return audio


## Stop every player, free audio, and give the audio server time to drop the stopped playbacks, so
## no stream or playback is still in use when the runner quits.
func _discard(audio: Node) -> void:
	for child: Node in audio.get_children():
		if child.has_method("stop"):
			child.call("stop")
	_tree().root.remove_child(audio)
	audio.free()
	await _tree().create_timer(0.1).timeout


func _snapshot_buses() -> Array[Dictionary]:
	var snapshot: Array[Dictionary] = []
	for index: int in range(AudioServer.bus_count):
		var effects: Array[Dictionary] = []
		for effect_index: int in range(AudioServer.get_bus_effect_count(index)):
			effects.append({
				"effect": AudioServer.get_bus_effect(index, effect_index),
				"enabled": AudioServer.is_bus_effect_enabled(index, effect_index),
			})
		snapshot.append({
			"name": AudioServer.get_bus_name(index),
			"send": AudioServer.get_bus_send(index),
			"volume_db": AudioServer.get_bus_volume_db(index),
			"mute": AudioServer.is_bus_mute(index),
			"solo": AudioServer.is_bus_solo(index),
			"effects": effects,
		})
	return snapshot


func _restore_buses(snapshot: Array[Dictionary]) -> void:
	while AudioServer.bus_count > 1:
		AudioServer.remove_bus(AudioServer.bus_count - 1)
	for index: int in range(snapshot.size()):
		if index >= AudioServer.bus_count:
			AudioServer.add_bus(index)
		AudioServer.set_bus_name(index, snapshot[index]["name"])
	for index: int in range(snapshot.size()):
		var entry: Dictionary = snapshot[index]
		AudioServer.set_bus_send(index, entry["send"])
		AudioServer.set_bus_volume_db(index, entry["volume_db"])
		AudioServer.set_bus_mute(index, entry["mute"])
		AudioServer.set_bus_solo(index, entry["solo"])
		for effect_index: int in range(AudioServer.get_bus_effect_count(index) - 1, -1, -1):
			AudioServer.remove_bus_effect(index, effect_index)
		for effect_entry: Dictionary in entry["effects"]:
			AudioServer.add_bus_effect(index, effect_entry["effect"])
			var added: int = AudioServer.get_bus_effect_count(index) - 1
			AudioServer.set_bus_effect_enabled(index, added, effect_entry["enabled"])


func _clear_extra_buses() -> void:
	while AudioServer.bus_count > 1:
		AudioServer.remove_bus(AudioServer.bus_count - 1)


func _check_db_eq(actual: float, expected: float, label: String) -> void:
	check(
		absf(actual - expected) < 0.001,
		"%s: expected %f dB, got %f dB" % [label, expected, actual],
	)


func _remove_saved_volumes() -> void:
	var absolute: String = ProjectSettings.globalize_path(SETTINGS_PATH)
	if FileAccess.file_exists(SETTINGS_PATH):
		check_eq(DirAccess.remove_absolute(absolute), OK, "remove %s" % SETTINGS_PATH)


## Return the child player that plays stream, or null.
func _player_for(audio: Node, stream: Resource) -> AudioStreamPlayer:
	for child: Node in audio.get_children():
		var player: AudioStreamPlayer = child as AudioStreamPlayer
		if player != null and player.stream == stream:
			return player
	return null


func _playing_count(audio: Node) -> int:
	var count: int = 0
	for child: Node in audio.get_children():
		if child.get("playing") == true:
			count += 1
	return count


func test_component_has_the_six_methods() -> void:
	var audio: Node = _audio(null)
	for method: String in METHODS:
		check(audio.has_method(method), "NmgAudio has %s" % method)
	audio.free()


func test_missing_sound_plays_nothing_and_warns_once() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var audio: Node = await _add(_audio(_table({})))
	take_warnings()
	audio.sfx("NotYetImported", Vector3(1, 0, 0))
	audio.sfx("NotYetImported", Vector3(1, 0, 0))
	var warnings: PackedStringArray = take_warnings()
	check_eq(warnings.size(), 1, "warnings for NotYetImported")
	if warnings.size() == 1:
		check(warnings[0].contains("NotYetImported"), "the warning names the sound: %s" % warnings[0])
	check_eq(_playing_count(audio), 0, "nothing plays")
	await _discard(audio)
	_restore_buses(saved_buses)


func test_music_repeat_crossfade_loop_and_stinger_duck() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var a_path: String = _save_wav("A")
	var b_path: String = _save_wav("B")
	var s_path: String = _save_wav("S")
	var audio: Node = await _add(_audio(_table({"A": a_path, "B": b_path, "S": s_path})))
	var duck_db: float = audio.get("duck_db")
	var a_stream: Resource = load(a_path)
	var b_stream: Resource = load(b_path)
	var s_stream: Resource = load(s_path)

	audio.music("A")
	var a_player: AudioStreamPlayer = _player_for(audio, a_stream)
	check(a_player != null and a_player.playing, "A plays")
	audio.music("A")
	check(
		_player_for(audio, a_stream) == a_player and a_player.playing,
		"a repeat of A keeps its player playing",
	)

	audio.music("B")
	var b_player: AudioStreamPlayer = _player_for(audio, b_stream)
	check(b_player != null and b_player.playing, "B plays")
	check(a_player != null and not a_player.playing, "A stops once B takes over")

	b_player.finished.emit()
	check(b_player.playing, "B plays again when it finishes")

	var base_db: float = b_player.volume_db
	audio.set("pitch_jitter", 0.5)
	audio.stinger("S")
	check(absf(b_player.volume_db - (base_db + duck_db)) < 0.001, "the music ducks by duck_db")
	var s_player: AudioStreamPlayer = _player_for(audio, s_stream)
	check(s_player != null and s_player.playing, "S plays")
	check_eq(s_player.pitch_scale, 1.0, "a stinger plays at its own pitch, without pitch_jitter")
	s_player.finished.emit()
	check_eq(b_player.volume_db, base_db, "the music returns when S finishes")
	await _discard(audio)
	_restore_buses(saved_buses)


## Let the streams really end, rather than emitting finished by hand: headless Godot mixes through
## its dummy audio driver, so a 0.2 s sound finishes in real time.
func test_music_loops_and_the_duck_ends_when_the_streams_really_end() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var m_path: String = _save_wav("RealEndMusic")
	var s_path: String = _save_wav("RealEndStinger")
	var audio: Node = await _add(_audio(_table({"M": m_path, "S": s_path})))
	audio.music("M")
	var m_player: AudioStreamPlayer = _player_for(audio, load(m_path))
	check(m_player != null and m_player.playing, "M plays")
	if m_player == null:
		await _discard(audio)
		_restore_buses(saved_buses)
		return
	var base_db: float = m_player.volume_db
	var m_ends: Array[int] = [0]
	m_player.finished.connect(func() -> void: m_ends[0] += 1)
	await _until(func() -> bool: return m_ends[0] > 0)
	check(m_ends[0] > 0, "M reached its end within %s s" % REAL_END_TIMEOUT_S)
	check(m_player.playing, "M plays again after it really ends")

	audio.stinger("S")
	var s_player: AudioStreamPlayer = _player_for(audio, load(s_path))
	check(s_player != null and s_player.playing, "S plays")
	check(m_player.volume_db < base_db, "the music ducks under S")
	if s_player != null:
		var s_ends: Array[int] = [0]
		s_player.finished.connect(func() -> void: s_ends[0] += 1)
		await _until(func() -> bool: return s_ends[0] > 0)
		check(s_ends[0] > 0, "S reached its end within %s s" % REAL_END_TIMEOUT_S)
	check_eq(m_player.volume_db, base_db, "the music returns when S really ends")
	await _discard(audio)
	_restore_buses(saved_buses)


func test_volumes_persist_to_a_new_component() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	_remove_saved_volumes()
	var first: Node = await _add(_audio(null, SETTINGS_PATH))
	check_eq(first.get("master_volume"), 1.0, "master volume before set_volumes")
	check_eq(first.get("music_volume"), 1.0, "music volume before set_volumes")
	first.set_volumes(0.8, 0.5, 1.0)
	await _discard(first)
	check(FileAccess.file_exists(SETTINGS_PATH), "set_volumes saved %s" % SETTINGS_PATH)
	# Reset bus volumes before creating the second component so we prove _ready applies them.
	AudioServer.set_bus_volume_db(AudioServer.get_bus_index(&"Master"), 0.0)
	AudioServer.set_bus_volume_db(AudioServer.get_bus_index(&"Music"), 0.0)
	AudioServer.set_bus_volume_db(AudioServer.get_bus_index(&"SFX"), -10.0)
	var second: Node = await _add(_audio(null, SETTINGS_PATH))
	check_eq(second.get("master_volume"), 0.8, "master volume")
	check_eq(second.get("music_volume"), 0.5, "music volume")
	check_eq(second.get("sfx_volume"), 1.0, "sfx volume")
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"Master")),
		linear_to_db(0.8),
		"Master bus volume loaded from saved settings",
	)
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"Music")),
		linear_to_db(0.5),
		"Music bus volume loaded from saved settings",
	)
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"SFX")),
		0.0,
		"SFX bus volume loaded from saved settings",
	)
	await _discard(second)
	_remove_saved_volumes()
	_restore_buses(saved_buses)


func test_new_volumes_reach_the_sfx_ui_and_positional_sounds_playing_now() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	_remove_saved_volumes()
	var pooled_path: String = _save_wav("Pooled")
	var ui_path: String = _save_wav("UiClick")
	var placed_path: String = _save_wav("Placed")
	var music_path: String = _save_wav("MusicVol")
	var table: Resource = _table({
		"Pooled": pooled_path,
		"UiClick": ui_path,
		"Placed": placed_path,
		"MusicVol": music_path,
	})
	var audio: Node = await _add(_audio(table, SETTINGS_PATH))
	audio.set("pitch_jitter", 0.0)
	audio.music("MusicVol")
	audio.sfx("Pooled")
	audio.ui("UiClick")
	audio.sfx("Placed", Vector3(2, 0, 0))
	var music_player: AudioStreamPlayer = _player_for(audio, load(music_path))
	var pooled: AudioStreamPlayer = _player_for(audio, load(pooled_path))
	var ui_player: AudioStreamPlayer = _player_for(audio, load(ui_path))
	var placed: AudioStreamPlayer3D = null
	for child: Node in audio.get_children():
		if child is AudioStreamPlayer3D:
			placed = child as AudioStreamPlayer3D
	check(music_player != null and music_player.playing, "the music plays")
	check(pooled != null and pooled.playing, "the pooled sfx plays")
	check(ui_player != null and ui_player.playing, "the ui sound plays")
	check(placed != null and placed.playing, "the positional sfx plays")
	check(pooled != null and absf(pooled.volume_db) < 0.001, "the pooled sfx starts at 0 dB")

	audio.set_volumes(0.5, 0.25, 0.4)
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"Master")),
		linear_to_db(0.5),
		"Master bus volume after set_volumes",
	)
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"Music")),
		linear_to_db(0.25),
		"Music bus volume after set_volumes",
	)
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"SFX")),
		linear_to_db(0.4),
		"SFX bus volume after set_volumes",
	)
	if music_player != null:
		check_eq(music_player.bus, &"Music", "music routed to Music")
		_check_db_eq(music_player.volume_db, 0.0, "music player stays at 0 dB")
	if pooled != null:
		check_eq(pooled.bus, &"SFX", "pooled sfx routed to SFX")
		_check_db_eq(pooled.volume_db, 0.0, "pooled sfx player stays at 0 dB")
	if ui_player != null:
		check_eq(ui_player.bus, &"SFX", "ui sound routed to SFX")
		_check_db_eq(ui_player.volume_db, 0.0, "ui player stays at 0 dB")
	if placed != null:
		check_eq(placed.bus, &"SFX", "positional sfx routed to SFX")
		_check_db_eq(placed.volume_db, 0.0, "positional sfx player stays at 0 dB")

	audio.set_volumes(0.0, 0.0, 0.0)
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"Master")),
		-80.0,
		"Master bus silent at 0",
	)
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"Music")),
		-80.0,
		"Music bus silent at 0",
	)
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"SFX")),
		-80.0,
		"SFX bus silent at 0",
	)
	check(FileAccess.file_exists(SETTINGS_PATH), "set_volumes saved %s" % SETTINGS_PATH)
	await _discard(audio)
	_remove_saved_volumes()
	_restore_buses(saved_buses)


func test_music_change_fades_over_crossfade_seconds() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var a_path: String = _save_wav("FadeA")
	var b_path: String = _save_wav("FadeB")
	var audio: Node = _audio(_table({"FadeA": a_path, "FadeB": b_path}))
	audio.set("crossfade_seconds", 0.2)
	await _add(audio)

	audio.music("FadeA")
	await _tree().create_timer(0.4).timeout
	var a_player: AudioStreamPlayer = _player_for(audio, load(a_path))
	check(a_player != null and absf(a_player.volume_db) < 0.01, "A has faded in to 0 dB")

	audio.music("FadeB")
	var b_player: AudioStreamPlayer = _player_for(audio, load(b_path))
	check(b_player != null and b_player.volume_db < -40.0, "B starts the fade near silence")
	await _tree().create_timer(0.4).timeout
	check(b_player != null and absf(b_player.volume_db) < 0.01, "B has faded in to 0 dB")
	check(a_player != null and a_player.volume_db < -40.0, "A has faded out")
	check(a_player != null and not a_player.playing, "A stops after its fade")
	await _discard(audio)
	_restore_buses(saved_buses)


func test_region_music_plays_the_theme_of_the_current_scene() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var theme_path: String = _save_wav("ForestTheme")
	var table: Resource = _table({"ForestTheme": theme_path}, {"Forest": "ForestTheme"})
	var audio: Node = await _add(_audio(table))
	var scene: Node = Node.new()
	scene.name = "Forest"
	_tree().root.add_child(scene)
	_tree().current_scene = scene
	audio.region_music()
	var player: AudioStreamPlayer = _player_for(audio, load(theme_path))
	check(player != null and player.playing, "the Forest theme plays")
	_tree().current_scene = null
	_tree().root.remove_child(scene)
	scene.free()
	await _discard(audio)
	_restore_buses(saved_buses)


func test_ready_ensures_master_music_and_sfx_buses() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	_clear_extra_buses()
	var audio: Node = await _add(_audio(null))
	var master_idx: int = AudioServer.get_bus_index(&"Master")
	var music_idx: int = AudioServer.get_bus_index(&"Music")
	var sfx_idx: int = AudioServer.get_bus_index(&"SFX")
	check(master_idx >= 0, "Master bus exists")
	check(music_idx >= 0, "Music bus exists")
	check(sfx_idx >= 0, "SFX bus exists")
	if music_idx >= 0:
		check_eq(AudioServer.get_bus_send(music_idx), &"Master", "Music sends to Master")
	if sfx_idx >= 0:
		check_eq(AudioServer.get_bus_send(sfx_idx), &"Master", "SFX sends to Master")
	var count_before: int = AudioServer.bus_count
	NmgAudioScript.ensure_buses()
	check_eq(AudioServer.bus_count, count_before, "ensure_buses is idempotent")
	await _discard(audio)
	_restore_buses(saved_buses)


func test_players_are_routed_to_music_and_sfx_buses() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var m_path: String = _save_wav("RouteMusic")
	var p_path: String = _save_wav("RoutePooled")
	var u_path: String = _save_wav("RouteUi")
	var pos_path: String = _save_wav("RoutePos")
	var s_path: String = _save_wav("RouteStinger")
	var table: Resource = _table({
		"M": m_path,
		"P": p_path,
		"U": u_path,
		"Pos": pos_path,
		"S": s_path,
	})
	var audio: Node = await _add(_audio(table))
	audio.music("M")
	audio.sfx("P")
	audio.ui("U")
	audio.sfx("Pos", Vector3(1, 2, 3))
	audio.stinger("S")
	var m_player: AudioStreamPlayer = _player_for(audio, load(m_path))
	var p_player: AudioStreamPlayer = _player_for(audio, load(p_path))
	var u_player: AudioStreamPlayer = _player_for(audio, load(u_path))
	var s_player: AudioStreamPlayer = _player_for(audio, load(s_path))
	var pos_player: AudioStreamPlayer3D = null
	for child: Node in audio.get_children():
		if child is AudioStreamPlayer3D:
			pos_player = child as AudioStreamPlayer3D
	check(m_player != null and m_player.bus == &"Music", "music uses Music bus")
	check(p_player != null and p_player.bus == &"SFX", "pooled sfx uses SFX bus")
	check(u_player != null and u_player.bus == &"SFX", "ui uses SFX bus")
	check(pos_player != null and pos_player.bus == &"SFX", "positional sfx uses SFX bus")
	check(s_player != null and s_player.bus == &"SFX", "stinger uses SFX bus")
	await _discard(audio)
	_restore_buses(saved_buses)


func test_bus_mute_and_effects_apply_without_calling_nmg_audio() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var m_path: String = _save_wav("BusMuteMusic")
	var p_path: String = _save_wav("BusFxPooled")
	var u_path: String = _save_wav("BusFxUi")
	var s_path: String = _save_wav("BusFxStinger")
	var pos_path: String = _save_wav("BusFxPos")
	var table: Resource = _table({
		"M": m_path,
		"P": p_path,
		"U": u_path,
		"S": s_path,
		"Pos": pos_path,
	})
	var audio: Node = await _add(_audio(table))
	audio.music("M")
	audio.sfx("P")
	audio.ui("U")
	audio.stinger("S")
	audio.sfx("Pos", Vector3(3, 0, 0))
	var music_idx: int = AudioServer.get_bus_index(&"Music")
	var sfx_idx: int = AudioServer.get_bus_index(&"SFX")
	var filter: AudioEffectLowPassFilter = AudioEffectLowPassFilter.new()
	AudioServer.set_bus_mute(music_idx, true)
	AudioServer.add_bus_effect(sfx_idx, filter)
	check(AudioServer.is_bus_mute(music_idx), "Music bus is muted")
	check_eq(AudioServer.get_bus_effect_count(sfx_idx), 1, "SFX bus has the effect")
	check_eq(_player_for(audio, load(m_path)).bus, &"Music", "music feeds muted Music bus")
	check_eq(_player_for(audio, load(p_path)).bus, &"SFX", "pooled sfx feeds effected SFX bus")
	check_eq(_player_for(audio, load(u_path)).bus, &"SFX", "ui feeds effected SFX bus")
	check_eq(_player_for(audio, load(s_path)).bus, &"SFX", "stinger feeds effected SFX bus")
	var pos_player: AudioStreamPlayer3D = null
	for child: Node in audio.get_children():
		if child is AudioStreamPlayer3D:
			pos_player = child as AudioStreamPlayer3D
	check(pos_player != null and pos_player.bus == &"SFX", "positional sfx feeds effected SFX bus")
	await _discard(audio)
	_restore_buses(saved_buses)


func test_stinger_ducking_leaves_music_bus_volume_unchanged() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	_remove_saved_volumes()
	var m_path: String = _save_wav("DuckBusMusic")
	var s_path: String = _save_wav("DuckBusStinger")
	var audio: Node = await _add(_audio(_table({"M": m_path, "S": s_path}), SETTINGS_PATH))
	audio.set_volumes(1.0, 0.5, 1.0)
	var music_idx: int = AudioServer.get_bus_index(&"Music")
	var expected_bus_db: float = linear_to_db(0.5)
	audio.music("M")
	var m_player: AudioStreamPlayer = _player_for(audio, load(m_path))
	var duck_db: float = audio.get("duck_db")
	_check_db_eq(m_player.volume_db, 0.0, "music starts at 0 dB")
	audio.stinger("S")
	var s_player: AudioStreamPlayer = _player_for(audio, load(s_path))
	_check_db_eq(m_player.volume_db, duck_db, "music ducks by duck_db")
	_check_db_eq(
		AudioServer.get_bus_volume_db(music_idx),
		expected_bus_db,
		"Music bus volume unchanged while ducked",
	)
	s_player.finished.emit()
	_check_db_eq(m_player.volume_db, 0.0, "music returns to 0 dB after stinger")
	_check_db_eq(
		AudioServer.get_bus_volume_db(music_idx),
		expected_bus_db,
		"Music bus volume unchanged after stinger",
	)
	await _discard(audio)
	_remove_saved_volumes()
	_restore_buses(saved_buses)


func test_missing_bus_falls_back_to_master_and_warns_once() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	_remove_saved_volumes()
	var m_path: String = _save_wav("MissBusM1")
	var m2_path: String = _save_wav("MissBusM2")
	var s_path: String = _save_wav("MissBusS1")
	var st_path: String = _save_wav("MissBusSt")
	var table: Resource = _table({"M1": m_path, "M2": m2_path, "S1": s_path, "St": st_path})
	var audio: Node = await _add(_audio(table, SETTINGS_PATH))
	_clear_extra_buses()
	take_warnings()
	audio.music("M1")
	audio.music("M2")
	audio.sfx("S1")
	audio.ui("S1")
	audio.sfx("S1", Vector3(1, 0, 0))
	audio.stinger("St")
	audio.set_volumes(0.5, 0.25, 0.75)
	var warnings: PackedStringArray = take_warnings()
	check_eq(warnings.size(), 2, "one warning each for missing Music and SFX: %s" % [warnings])
	var saw_music: bool = false
	var saw_sfx: bool = false
	for warning: String in warnings:
		check(warning.contains("NmgAudio:"), "warning prefixed with NmgAudio:: %s" % warning)
		if warning.contains("Music"):
			saw_music = true
		if warning.contains("SFX"):
			saw_sfx = true
	check(saw_music, "warning names Music")
	check(saw_sfx, "warning names SFX")
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"Master")),
		linear_to_db(0.5),
		"Master volume updates even when Music and SFX are missing",
	)
	check_eq(_player_for(audio, load(m2_path)).bus, &"Master", "music falls back to Master")
	check_eq(_player_for(audio, load(st_path)).bus, &"Master", "stinger falls back to Master")
	for child: Node in audio.get_children():
		if child is AudioStreamPlayer3D:
			check_eq(
				(child as AudioStreamPlayer3D).bus,
				&"Master",
				"positional sfx falls back to Master",
			)
	for child: Node in audio.get_children():
		var player: AudioStreamPlayer = child as AudioStreamPlayer
		if player != null and player.stream == load(s_path):
			check_eq(player.bus, &"Master", "pooled/ui sfx falls back to Master")
	await _discard(audio)
	_remove_saved_volumes()
	_restore_buses(saved_buses)


func test_ensure_buses_preserves_existing_layout_and_effects() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	_clear_extra_buses()
	var custom_idx: int = AudioServer.bus_count
	AudioServer.add_bus(custom_idx)
	AudioServer.set_bus_name(custom_idx, &"Voice")
	AudioServer.set_bus_send(custom_idx, &"Master")
	AudioServer.set_bus_volume_db(custom_idx, -6.5)
	var reverb: AudioEffectReverb = AudioEffectReverb.new()
	AudioServer.add_bus_effect(custom_idx, reverb)
	var music_idx: int = AudioServer.bus_count
	AudioServer.add_bus(music_idx)
	AudioServer.set_bus_name(music_idx, &"Music")
	AudioServer.set_bus_send(music_idx, &"Voice")
	AudioServer.set_bus_volume_db(music_idx, -3.0)

	var audio: Node = await _add(_audio(null))
	check_eq(AudioServer.get_bus_name(0), "Master", "Master stays at index 0")
	check_eq(AudioServer.get_bus_name(1), "Voice", "Voice stays at index 1")
	check_eq(AudioServer.get_bus_send(1), &"Master", "Voice send unchanged")
	_check_db_eq(AudioServer.get_bus_volume_db(1), -6.5, "Voice volume unchanged")
	check_eq(AudioServer.get_bus_effect_count(1), 1, "Voice effect kept")
	check_eq(AudioServer.get_bus_effect(1, 0), reverb, "Voice effect instance unchanged")
	check_eq(AudioServer.get_bus_name(2), "Music", "Music stays at index 2")
	check_eq(AudioServer.get_bus_send(2), &"Voice", "Music send unchanged")
	_check_db_eq(AudioServer.get_bus_volume_db(2), -3.0, "Music volume unchanged")
	var sfx_idx: int = AudioServer.get_bus_index(&"SFX")
	check_eq(sfx_idx, 3, "missing SFX bus appended at index 3")
	check_eq(AudioServer.get_bus_send(sfx_idx), &"Master", "added SFX sends to Master")
	await _discard(audio)
	_restore_buses(saved_buses)


func test_second_component_without_saved_file_does_not_overwrite_bus_volumes() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	_remove_saved_volumes()
	var first: Node = await _add(_audio(null, SETTINGS_PATH))
	first.set_volumes(0.5, 0.25, 0.75)
	var second: Node = await _add(_audio(null, UNSAVED_SETTINGS_PATH))
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"Master")),
		linear_to_db(0.5),
		"Master volume preserved when second component enters",
	)
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"Music")),
		linear_to_db(0.25),
		"Music volume preserved when second component enters",
	)
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"SFX")),
		linear_to_db(0.75),
		"SFX volume preserved when second component enters",
	)
	await _discard(second)
	await _discard(first)
	_remove_saved_volumes()
	_restore_buses(saved_buses)


func test_sfx_on_follows_node_and_frees_when_finished() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var s_path: String = _save_wav("FollowSfx")
	var audio: Node = await _add(_audio(_table({"Follow": s_path})))
	audio.set("pitch_jitter", 0.05)
	var target: Node3D = Node3D.new()
	_tree().root.add_child(target)
	target.global_position = Vector3(1, 2, 3)

	audio.sfx_on("Follow", target)
	var player: AudioStreamPlayer3D = null
	for child: Node in target.get_children():
		if child is AudioStreamPlayer3D:
			player = child as AudioStreamPlayer3D
	check(player != null and player.playing, "sfx_on starts playing on target")
	if player != null:
		check_eq(player.bus, &"SFX", "sfx_on uses SFX bus")
		_check_db_eq(player.volume_db, 0.0, "sfx_on plays at unity on SFX bus")
		check(
			player.pitch_scale >= 0.95 and player.pitch_scale <= 1.05,
			"sfx_on applies pitch_jitter: %f" % player.pitch_scale,
		)
		target.global_position = Vector3(10, 0, -5)
		check_eq(
			player.global_position,
			Vector3(10, 0, -5),
			"sfx_on player follows target movement",
		)
		var ends: Array[int] = [0]
		player.finished.connect(func() -> void: ends[0] += 1)
		await _until(func() -> bool: return ends[0] > 0)
		await _tree().process_frame
		check(not is_instance_valid(player), "sfx_on player frees when sound finishes")
	_tree().root.remove_child(target)
	target.free()
	await _discard(audio)
	_restore_buses(saved_buses)


func test_sfx_on_cleans_up_when_node_leaves_tree_or_is_freed() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var s_path: String = _save_wav("FollowCleanup")
	var audio: Node = await _add(_audio(_table({"Follow": s_path})))

	# Case 1: target removed from tree mid-sound
	var removed_target: Node3D = Node3D.new()
	_tree().root.add_child(removed_target)
	audio.sfx_on("Follow", removed_target)
	var removed_player: AudioStreamPlayer3D = removed_target.get_child(0) as AudioStreamPlayer3D
	check(removed_player != null and removed_player.playing, "sfx_on playing before remove")
	_tree().root.remove_child(removed_target)
	await _tree().process_frame
	check(not is_instance_valid(removed_player), "sfx_on player freed when target leaves tree")
	removed_target.free()

	# Case 2: target freed mid-sound
	var freed_target: Node3D = Node3D.new()
	_tree().root.add_child(freed_target)
	audio.sfx_on("Follow", freed_target)
	var freed_player: AudioStreamPlayer3D = freed_target.get_child(0) as AudioStreamPlayer3D
	check(freed_player != null and freed_player.playing, "sfx_on playing before free")
	freed_target.free()
	await _tree().process_frame
	check(not is_instance_valid(freed_player), "sfx_on player freed when target is freed")
	await _discard(audio)
	_restore_buses(saved_buses)


func test_loop_player_is_caller_owned_and_duplicates_stream() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var s_path: String = _save_wav("LoopTest")
	var audio: Node = await _add(_audio(_table({"Engine": s_path})))
	var shared: AudioStreamWAV = load(s_path) as AudioStreamWAV
	check_eq(shared.loop_mode, AudioStreamWAV.LOOP_DISABLED, "source WAV starts non-looping")

	var unparented: AudioStreamPlayer = audio.loop_player("Engine") as AudioStreamPlayer
	check(unparented != null, "loop_player returns AudioStreamPlayer without attach_to")
	if unparented != null:
		check(not unparented.playing, "loop_player starts stopped")
		check(unparented.get_parent() == null, "loop_player is unparented")
		check_eq(unparented.bus, &"SFX", "loop_player uses SFX bus")
		_check_db_eq(unparented.volume_db, 0.0, "loop_player starts at 0 dB")
		var dup_wav: AudioStreamWAV = unparented.stream as AudioStreamWAV
		check(dup_wav != null and dup_wav != shared, "loop_player duplicates stream")
		if dup_wav != null:
			check_eq(dup_wav.loop_mode, AudioStreamWAV.LOOP_FORWARD, "duplicate enables looping")
			check(dup_wav.loop_end > 0, "duplicate sets loop_end to sample count")
		check_eq(shared.loop_mode, AudioStreamWAV.LOOP_DISABLED, "shared WAV stays non-looping")
		unparented.free()

	var holder: Node3D = Node3D.new()
	_tree().root.add_child(holder)
	var attached: AudioStreamPlayer3D = audio.loop_player("Engine", holder) as AudioStreamPlayer3D
	check(attached != null, "loop_player returns AudioStreamPlayer3D with attach_to")
	if attached != null:
		check_eq(attached.get_parent(), holder, "attached loop_player parented to attach_to")
		check(not attached.playing, "attached loop_player starts stopped")
		check_eq(attached.bus, &"SFX", "attached loop_player uses SFX bus")
		attached.play()
		await _tree().process_frame
		check(attached.playing and is_instance_valid(attached), "component leaves player alive")
		attached.stop()
		attached.free()
	_tree().root.remove_child(holder)
	holder.free()
	await _discard(audio)
	_restore_buses(saved_buses)


func test_loop_player_follows_volume_changes_anywhere_and_survives_free() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	_remove_saved_volumes()
	var s_path: String = _save_wav("LoopVol")
	var audio: Node = await _add(_audio(_table({"Hum": s_path}), SETTINGS_PATH))
	var elsewhere: Node = Node.new()
	_tree().root.add_child(elsewhere)
	var player: AudioStreamPlayer = audio.loop_player("Hum") as AudioStreamPlayer
	elsewhere.add_child(player)
	player.play()
	audio.set_volumes(0.5, 1.0, 0.4)
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"Master")),
		linear_to_db(0.5),
		"Master bus updated for elsewhere loop_player",
	)
	_check_db_eq(
		AudioServer.get_bus_volume_db(AudioServer.get_bus_index(&"SFX")),
		linear_to_db(0.4),
		"SFX bus updated for elsewhere loop_player",
	)
	check(player.bus == &"SFX" and player.playing, "elsewhere loop_player stays on SFX bus")
	player.stop()
	elsewhere.remove_child(player)
	player.free()
	audio.set_volumes(0.8, 1.0, 0.7)
	_tree().root.remove_child(elsewhere)
	elsewhere.free()
	await _discard(audio)
	_remove_saved_volumes()
	_restore_buses(saved_buses)


func test_stream_for_and_unknown_helpers_share_single_warning() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var s_path: String = _save_wav("DoorCreak")
	var audio: Node = await _add(_audio(_table({"DoorCreak": s_path})))
	var target: Node3D = Node3D.new()
	_tree().root.add_child(target)

	var found: AudioStream = audio.stream_for("DoorCreak")
	check(found != null and found == load(s_path), "stream_for returns cached AudioStream")

	take_warnings()
	check(audio.stream_for("Missing") == null, "stream_for returns null for missing")
	audio.sfx("Missing")
	audio.sfx_on("Missing", target)
	check(audio.loop_player("Missing") == null, "loop_player returns null for missing")
	check(audio.loop_player("Missing", target) == null, "attached loop_player returns null")
	var warnings: PackedStringArray = take_warnings()
	check_eq(warnings.size(), 1, "one shared warning across all helpers: %s" % [warnings])
	if warnings.size() == 1:
		check(warnings[0].contains("NmgAudio:"), "warning prefixed with NmgAudio:")
		check(warnings[0].contains("Missing"), "warning names Missing")
	check_eq(target.get_child_count(), 0, "no player attached for missing sound")
	_tree().root.remove_child(target)
	target.free()
	await _discard(audio)
	_restore_buses(saved_buses)


func test_current_music_tracks_active_track_and_ignores_unknown() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var m_path: String = _save_wav("ForestThemeCur")
	var audio: Node = await _add(_audio(_table({"ForestTheme": m_path})))
	check_eq(audio.current_music(), &"", "current_music starts empty")
	audio.music("ForestTheme")
	check_eq(audio.current_music(), &"ForestTheme", "current_music updates on valid track")
	take_warnings()
	audio.music("UnknownTrack")
	var warnings: PackedStringArray = take_warnings()
	check_eq(warnings.size(), 1, "unknown track warns once")
	check_eq(audio.current_music(), &"ForestTheme", "current_music unchanged on unknown track")
	await _discard(audio)
	_restore_buses(saved_buses)


func test_stop_all_stops_players_kills_fades_releases_streams_and_clears_state() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	_remove_saved_volumes()
	var m1_path: String = _save_wav("StopM1")
	var m2_path: String = _save_wav("StopM2")
	var sfx_path: String = _save_wav("StopSfx")
	var pos_path: String = _save_wav("StopPos")
	var st_path: String = _save_wav("StopSt")
	var table: Resource = _table({
		"M1": m1_path,
		"M2": m2_path,
		"Sfx": sfx_path,
		"Pos": pos_path,
		"St": st_path,
	})
	var audio: Node = _audio(table, SETTINGS_PATH)
	audio.set("crossfade_seconds", 2.0)
	await _add(audio)
	audio.set_volumes(0.7, 0.5, 0.8)
	var saved_before: String = FileAccess.get_file_as_string(SETTINGS_PATH)

	audio.music("M1")
	audio.music("M2")
	audio.sfx("Sfx")
	audio.sfx("Pos", Vector3(2, 0, 0))
	audio.stinger("St")
	var pos_player: AudioStreamPlayer3D = null
	for child: Node in audio.get_children():
		if child is AudioStreamPlayer3D:
			pos_player = child as AudioStreamPlayer3D
	check(pos_player != null and pos_player.playing, "positional player playing before stop_all")
	check(not (audio.get("_fades") as Dictionary).is_empty(), "fades running before stop_all")
	check(audio.get("_ducked") == true, "ducked before stop_all")

	audio.stop_all()

	check_eq(audio.current_music(), &"", "current_music cleared")
	check_eq(audio.get("_ducked"), false, "duck state cleared")
	check((audio.get("_fades") as Dictionary).is_empty(), "fade bookkeeping cleared")
	check(not is_instance_valid(pos_player), "positional player freed")
	for child: Node in audio.get_children():
		check(not (child is AudioStreamPlayer3D), "no positional player remains")
		var player: AudioStreamPlayer = child as AudioStreamPlayer
		if player != null:
			check(not player.playing, "player stopped by stop_all")
			check(player.stream == null, "player stream released by stop_all")
	check_eq(
		FileAccess.get_file_as_string(SETTINGS_PATH),
		saved_before,
		"settings_path untouched by stop_all",
	)
	await _discard(audio)
	_remove_saved_volumes()
	_restore_buses(saved_buses)


func test_exit_tree_runs_stop_all_automatically() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var m_path: String = _save_wav("ExitM")
	var sfx_path: String = _save_wav("ExitSfx")
	var pos_path: String = _save_wav("ExitPos")
	var audio: Node = _audio(_table({"M": m_path, "Sfx": sfx_path, "Pos": pos_path}))
	audio.set("crossfade_seconds", 2.0)
	await _add(audio)
	audio.music("M")
	audio.sfx("Sfx")
	audio.sfx("Pos", Vector3(1, 0, 0))
	var pos_player: AudioStreamPlayer3D = null
	for child: Node in audio.get_children():
		if child is AudioStreamPlayer3D:
			pos_player = child as AudioStreamPlayer3D

	check(pos_player != null and pos_player.playing, "positional player playing before exit")
	_tree().root.remove_child(audio)
	check_eq(audio.current_music(), &"", "current_music cleared on exit")
	check_eq(audio.get("_ducked"), false, "duck state cleared on exit")
	check((audio.get("_fades") as Dictionary).is_empty(), "fades cleared on exit")
	check(not is_instance_valid(pos_player), "positional freed on exit")
	for child: Node in audio.get_children():
		var player: AudioStreamPlayer = child as AudioStreamPlayer
		if player != null:
			check(not player.playing, "player stopped on exit")
			check(player.stream == null, "stream released on exit")
	audio.free()
	_restore_buses(saved_buses)


func test_playback_restarts_cleanly_after_stop_all() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var m_path: String = _save_wav("RestartM")
	var s_path: String = _save_wav("RestartS")
	var u_path: String = _save_wav("RestartU")
	var st_path: String = _save_wav("RestartSt")
	var table: Resource = _table({"M": m_path, "S": s_path, "U": u_path, "St": st_path})
	var audio: Node = await _add(_audio(table))
	audio.music("M")
	audio.stop_all()
	audio.music("M")
	var m_player: AudioStreamPlayer = _player_for(audio, load(m_path))
	check(m_player != null and m_player.playing, "same track plays again after stop_all")
	check_eq(audio.current_music(), &"M", "current_music updated on restart")
	audio.sfx("S")
	audio.ui("U")
	audio.stinger("St")
	check(_player_for(audio, load(s_path)) != null, "sfx works after stop_all")
	check(_player_for(audio, load(u_path)) != null, "ui works after stop_all")
	check(_player_for(audio, load(st_path)) != null, "stinger works after stop_all")
	await _discard(audio)
	_restore_buses(saved_buses)


func test_stopped_music_does_not_restart_itself() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var m_path: String = _save_wav("NoRestartM")
	var st_path: String = _save_wav("NoRestartSt")
	var audio: Node = await _add(_audio(_table({"M": m_path, "St": st_path})))
	audio.music("M")
	audio.stinger("St")
	audio.stop_all()
	for child: Node in audio.get_children():
		var player: AudioStreamPlayer = child as AudioStreamPlayer
		if player != null:
			player.finished.emit()
	await _tree().process_frame
	for child: Node in audio.get_children():
		var player: AudioStreamPlayer = child as AudioStreamPlayer
		if player != null:
			check(not player.playing, "stopped music does not restart after finished signal")
	await _discard(audio)
	_restore_buses(saved_buses)


func test_stop_all_is_safe_before_ready_when_idle_and_repeated() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var audio: Node = _audio(null)
	audio.stop_all()
	await _add(audio)
	audio.stop_all()
	audio.stop_all()
	check_eq(audio.current_music(), &"", "idle repeated stop_all leaves current_music empty")
	await _discard(audio)
	_restore_buses(saved_buses)


func test_set_region_plays_theme_without_matching_scene_name() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var theme_path: String = _save_wav("SetRegionForest")
	var table: Resource = _table({"ForestTheme": theme_path}, {"Forest": "ForestTheme"})
	var audio: Node = await _add(_audio(table))
	var scene: Node = Node.new()
	scene.name = "TestScene"
	_tree().root.add_child(scene)
	_tree().current_scene = scene

	audio.set_region("Forest")
	var player: AudioStreamPlayer = _player_for(audio, load(theme_path))
	check(player != null and player.playing, "ForestTheme plays for non-Forest scene")
	check_eq(audio.current_music(), &"ForestTheme", "current_music matches ForestTheme")

	_tree().current_scene = null
	_tree().root.remove_child(scene)
	scene.free()
	await _discard(audio)
	_restore_buses(saved_buses)


func test_set_region_switches_crossfades_and_repeats_are_noops() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var forest_path: String = _save_wav("SwitchForest")
	var harbor_path: String = _save_wav("SwitchHarbor")
	var table: Resource = _table(
		{"ForestTheme": forest_path, "HarborTheme": harbor_path},
		{"Forest": "ForestTheme", "Harbor": "HarborTheme"},
	)
	var audio: Node = await _add(_audio(table))
	audio.set_region("Forest")
	var forest_player: AudioStreamPlayer = _player_for(audio, load(forest_path))
	check(forest_player != null and forest_player.playing, "ForestTheme starts")

	audio.set_region("Harbor")
	var harbor_player: AudioStreamPlayer = _player_for(audio, load(harbor_path))
	check(harbor_player != null and harbor_player.playing, "HarborTheme starts")
	check(forest_player != null and not forest_player.playing, "ForestTheme stops")

	audio.set_region("Harbor")
	check(
		_player_for(audio, load(harbor_path)) == harbor_player and harbor_player.playing,
		"repeating set_region Harbor keeps its player",
	)
	await _discard(audio)
	_restore_buses(saved_buses)


func test_set_region_unknown_warns_once_and_keeps_playing() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var forest_path: String = _save_wav("UnknownRegForest")
	var table: Resource = _table({"ForestTheme": forest_path}, {"Forest": "ForestTheme"})
	var audio: Node = await _add(_audio(table))
	audio.set_region("Forest")
	var player: AudioStreamPlayer = _player_for(audio, load(forest_path))

	take_warnings()
	audio.set_region("Cave")
	audio.set_region("Cave")
	var warnings: PackedStringArray = take_warnings()
	check_eq(warnings.size(), 1, "one warning for missing region Cave: %s" % [warnings])
	if warnings.size() == 1:
		check(warnings[0].contains("NmgAudio:"), "warning prefixed with NmgAudio:")
		check(warnings[0].contains("Cave"), "warning names Cave")
	check(player != null and player.playing, "current music keeps playing")
	check_eq(audio.current_music(), &"ForestTheme", "current_music unchanged")
	await _discard(audio)
	_restore_buses(saved_buses)


func test_explicit_set_region_is_not_overridden_by_deferred_scene_lookup() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var forest_path: String = _save_wav("OverrideForest")
	var harbor_path: String = _save_wav("OverrideHarbor")
	var table: Resource = _table(
		{"ForestTheme": forest_path, "HarborTheme": harbor_path},
		{"Forest": "ForestTheme", "Harbor": "HarborTheme"},
	)
	var scene: Node = Node.new()
	scene.name = "Forest"
	_tree().root.add_child(scene)
	_tree().current_scene = scene

	var audio: Node = _audio(table)
	_tree().root.add_child(audio)
	# Call set_region in the same frame _ready schedules _auto_region_music deferred.
	audio.set_region("Harbor")
	await _tree().process_frame
	await _tree().process_frame
	check_eq(audio.current_music(), &"HarborTheme", "HarborTheme kept over Forest scene lookup")
	check(_player_for(audio, load(forest_path)) == null, "ForestTheme never started")
	check(
		_player_for(audio, load(harbor_path)) != null,
		"HarborTheme player active",
	)
	_tree().current_scene = null
	_tree().root.remove_child(scene)
	scene.free()
	await _discard(audio)
	_restore_buses(saved_buses)


func test_region_music_stays_silent_for_scene_without_theme() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var table: Resource = _table({}, {"Forest": "ForestTheme"})
	var scene: Node = Node.new()
	scene.name = "Menu"
	_tree().root.add_child(scene)
	_tree().current_scene = scene

	take_warnings()
	var audio: Node = await _add(_audio(table))
	audio.region_music()
	var warnings: PackedStringArray = take_warnings()
	check_eq(warnings.size(), 0, "region_music is silent for scene without theme")
	check_eq(audio.current_music(), &"", "no track started for Menu")

	_tree().current_scene = null
	_tree().root.remove_child(scene)
	scene.free()
	await _discard(audio)
	_restore_buses(saved_buses)


func test_two_regions_sharing_one_track_do_not_restart_it() -> void:
	var saved_buses: Array[Dictionary] = _snapshot_buses()
	var forest_path: String = _save_wav("SharedForest")
	var table: Resource = _table(
		{"ForestTheme": forest_path},
		{"Forest": "ForestTheme", "ForestEdge": "ForestTheme"},
	)
	var audio: Node = await _add(_audio(table))
	audio.set_region("Forest")
	var first_player: AudioStreamPlayer = _player_for(audio, load(forest_path))
	check(first_player != null and first_player.playing, "ForestTheme starts for Forest")

	audio.set_region("ForestEdge")
	check(
		_player_for(audio, load(forest_path)) == first_player and first_player.playing,
		"ForestEdge sharing ForestTheme keeps the same player playing",
	)
	check_eq(audio.current_music(), &"ForestTheme", "current_music stays ForestTheme")
	await _discard(audio)
	_restore_buses(saved_buses)
