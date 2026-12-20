class_name NmgAudio
extends Node
## Plays imported sounds by name (#237): sound effects, optionally positional, UI sounds, music that
## crossfades and loops, and stingers that duck the music.
##
## The scaffolded <Name>Component extends this and loads its table in _init. Gameplay calls
## sfx("DoorCreak", position), ui("Click"), music("ForestTheme"), and stinger("Fanfare"). A
## name the table does not hold plays nothing and pushes one warning.
##
## Audio buses (#323): Master, Music, and SFX are the public bus contract. _ready ensures Music and
## SFX exist and send to Master without altering existing buses, their order, sends, volumes, mute
## states, or effects. Music players route to Music; pooled, positional, UI, and stinger players
## route to SFX. Volumes are linear 0 to 1, drive the Master, Music, and SFX buses directly (no
## per-player volume multiplication), and persist in settings_path. If a target bus is missing when
## a sound plays or volumes are applied, the player falls back to Master with one warning per bus.
##
## Ownership (#324): sfx, ui, music, stinger, and sfx_on are owned by the component (sfx_on players
## parent to the target Node3D and stop and free themselves when finished or when the target leaves
## the tree). loop_player returns a caller-owned looping player that the component never tracks,
## stops, reuses, or frees; the caller starts, stops, and frees it. stream_for exposes the shared
## cached stream lookup with the same single warning per missing name, and current_music returns
## the active track name (empty when none has started).
##
## Cleanup (#325): stop_all stops every player owned by this component, kills fade tweens, frees
## positional one-shot players, releases streams, and clears track and duck state. _exit_tree calls
## stop_all automatically when the node leaves the tree or the game quits.
##
## Regions (#326): _ready calls region_music deferred to match the current scene's name when no
## explicit region has been set. Use set_region(region_name) instead for test scenes, sub-areas,
## streamed or additively loaded regions, or scenes whose root node does not match the region's
## asset name.

const MIN_DB: float = -80.0
const VOLUMES_SECTION: String = "volumes"
const MUSIC_PLAYERS: int = 2
const MASTER_BUS: StringName = &"Master"
const MUSIC_BUS: StringName = &"Music"
const SFX_BUS: StringName = &"SFX"
const EXIT_FLUSH_MS: int = 100

## Sound names to res:// paths, and region scene names to their theme.
@export var table: NmgAudioTable
## Seconds a music change fades over. 0 switches at once.
@export var crossfade_seconds: float = 1.0
## How far the music drops, in dB, while a stinger plays.
@export var duck_db: float = -12.0
## Each sound plays at a pitch within 1 plus or minus this factor.
@export var pitch_jitter: float = 0.05
## Where set_volumes saves the volumes and _ready loads them.
@export var settings_path: String = "user://nmg_audio.cfg"

## Linear volumes from 0 to 1, saved by set_volumes.
var master_volume: float = 1.0
var music_volume: float = 1.0
var sfx_volume: float = 1.0

var _music_players: Array[AudioStreamPlayer] = []
var _music_slot: int = 0
var _music_name: StringName = &""
var _stinger_player: AudioStreamPlayer = null
var _sfx_pool: Array[AudioStreamPlayer] = []
var _fades: Dictionary = {}
var _ducked: bool = false
var _warned: Dictionary = {}
var _warned_buses: Dictionary = {}
var _stopped_on_exit: bool = false
var _region_explicit: bool = false
var _warned_regions: Dictionary = {}


## Ensure the Music and SFX buses exist and send to Master. Existing buses, their order, sends,
## volumes, mute states, and effects are left unchanged.
static func ensure_buses() -> void:
	for bus_name: StringName in [MUSIC_BUS, SFX_BUS]:
		if AudioServer.get_bus_index(bus_name) >= 0:
			continue
		var index: int = AudioServer.bus_count
		AudioServer.add_bus(index)
		AudioServer.set_bus_name(index, bus_name)
		AudioServer.set_bus_send(index, MASTER_BUS)


func _ready() -> void:
	ensure_buses()
	_ensure_players()
	if _load_volumes():
		_apply_bus_volumes()
	call_deferred("_auto_region_music")


func _exit_tree() -> void:
	var was_playing: bool = _stopped_on_exit or _has_playing_player()
	_stopped_on_exit = false
	stop_all()
	# Godot's AudioServer releases stopped AudioStreamPlaybacks asynchronously on its mix thread.
	# Waiting one mix cycle after stopping on exit prevents ObjectDB/resource leak warnings.
	if was_playing:
		OS.delay_msec(EXIT_FLUSH_MS)


## Stop every player owned by this component, kill running fade tweens, free positional one-shot
## players, release held streams, and clear current track and duck state. Runs automatically when
## this node leaves the tree. Safe before _ready, when idle, or called repeatedly. Saved volumes
## and settings_path are untouched.
func stop_all() -> void:
	_music_name = &""
	_ducked = false
	for tween: Tween in _fades.values():
		if tween != null and is_instance_valid(tween):
			tween.kill()
	_fades.clear()
	for player: AudioStreamPlayer in _music_players:
		if is_instance_valid(player):
			player.stop()
			player.stream = null
	if _stinger_player != null and is_instance_valid(_stinger_player):
		_stinger_player.stop()
		_stinger_player.stream = null
	for player: AudioStreamPlayer in _sfx_pool:
		if is_instance_valid(player):
			player.stop()
			player.stream = null
	for child: Node in get_children():
		if child is AudioStreamPlayer3D:
			var player_3d: AudioStreamPlayer3D = child as AudioStreamPlayer3D
			player_3d.stop()
			player_3d.stream = null
			remove_child(player_3d)
			player_3d.free()


## Play a sound effect. A zero position plays it without a place. Any other position plays it
## through an AudioStreamPlayer3D there, which is freed when it finishes.
func sfx(sound_name: StringName, position: Vector3 = Vector3.ZERO) -> void:
	var stream: AudioStream = stream_for(sound_name)
	if stream == null:
		return
	if position == Vector3.ZERO:
		_play_pooled(stream, _jitter())
		return
	var player: AudioStreamPlayer3D = AudioStreamPlayer3D.new()
	player.stream = stream
	player.bus = _resolve_bus(SFX_BUS)
	player.volume_db = 0.0
	player.pitch_scale = _jitter()
	add_child(player)
	if player.is_inside_tree():
		player.global_position = position
	else:
		player.position = position
	player.finished.connect(player.queue_free)
	player.tree_exiting.connect(_on_player_tree_exiting.bind(player))
	player.play()


## Play a sound effect attached to target so it follows target's position with pitch_jitter on the
## SFX bus. The player stops and frees itself when it finishes or when target leaves the tree;
## the component holds no reference to target or the player. Does nothing if target is invalid or
## outside the scene tree.
func sfx_on(sound_name: StringName, target: Node3D) -> void:
	if target == null or not is_instance_valid(target) or not target.is_inside_tree():
		return
	var stream: AudioStream = stream_for(sound_name)
	if stream == null:
		return
	var player: AudioStreamPlayer3D = AudioStreamPlayer3D.new()
	player.stream = stream
	player.bus = _resolve_bus(SFX_BUS)
	player.volume_db = 0.0
	player.pitch_scale = _jitter()
	target.add_child(player)
	player.finished.connect(player.queue_free)
	player.tree_exiting.connect(NmgAudio._stop_and_free_player.bind(player))
	player.play()


## Return a caller-owned looping player for sound_name on the SFX bus, not yet playing, or null if
## the sound is missing (warning once). When attach_to is given, returns an AudioStreamPlayer3D
## parented to attach_to; otherwise returns an unparented AudioStreamPlayer. The caller owns the
## player and must start, stop, and free it; the component never tracks, stops, reuses, or frees
## it. The stream is duplicated before enabling looping so the cached resource is unchanged.
func loop_player(sound_name: StringName, attach_to: Node3D = null) -> Node:
	var stream: AudioStream = stream_for(sound_name)
	if stream == null:
		return null
	var looping: AudioStream = _make_looping(stream)
	var bus_name: StringName = _resolve_bus(SFX_BUS)
	if attach_to != null and is_instance_valid(attach_to):
		var player_3d: AudioStreamPlayer3D = AudioStreamPlayer3D.new()
		player_3d.stream = looping
		player_3d.bus = bus_name
		player_3d.volume_db = 0.0
		attach_to.add_child(player_3d)
		return player_3d
	var player: AudioStreamPlayer = AudioStreamPlayer.new()
	player.stream = looping
	player.bus = bus_name
	player.volume_db = 0.0
	return player


## Return the imported AudioStream for sound_name, or null after one NmgAudio: warning for that
## name. The warning tracker is shared with sfx, sfx_on, ui, music, stinger, and loop_player.
func stream_for(sound_name: StringName) -> AudioStream:
	var path: String = _path_for(sound_name)
	var problem: String = ""
	if path.is_empty():
		problem = "no sound named %s" % sound_name
	elif not ResourceLoader.exists(path):
		problem = "%s is not imported at %s" % [sound_name, path]
	if not problem.is_empty():
		if not _warned.has(sound_name):
			_warned[sound_name] = true
			push_warning("NmgAudio: " + problem)
		return null
	return load(path) as AudioStream


## Return the name of the current music track, or an empty StringName when no track has started.
func current_music() -> StringName:
	return _music_name


## Play a UI sound at the sfx volume, without a place or a pitch change.
func ui(sound_name: StringName) -> void:
	var stream: AudioStream = stream_for(sound_name)
	if stream != null:
		_play_pooled(stream, 1.0)


## Play the named track, crossfading from the track playing now. A repeat of the current track
## changes nothing, so it keeps its player and its stream.
func music(sound_name: StringName) -> void:
	if sound_name == _music_name:
		return
	var stream: AudioStream = stream_for(sound_name)
	if stream == null:
		return
	_ensure_players()
	var outgoing: AudioStreamPlayer = _music_players[_music_slot]
	_music_slot = (_music_slot + 1) % MUSIC_PLAYERS
	var incoming: AudioStreamPlayer = _music_players[_music_slot]
	_music_name = sound_name
	incoming.stream = stream
	incoming.bus = _resolve_bus(MUSIC_BUS)
	incoming.volume_db = MIN_DB
	incoming.play()
	_fade(incoming, _music_target_db(), crossfade_seconds, false)
	if outgoing.playing:
		_fade(outgoing, MIN_DB, crossfade_seconds, true)


## Play a one-shot stinger over the music. The music ducks by duck_db until the stinger finishes.
## A stinger is musical, so it plays at its own pitch: pitch_jitter applies to sfx only.
func stinger(sound_name: StringName) -> void:
	var stream: AudioStream = stream_for(sound_name)
	if stream == null:
		return
	_ensure_players()
	_stinger_player.stream = stream
	_stinger_player.bus = _resolve_bus(SFX_BUS)
	_stinger_player.volume_db = 0.0
	_stinger_player.pitch_scale = 1.0
	_stinger_player.play()
	_ducked = true
	_refresh_music_volume(crossfade_seconds)


## Play the table's theme for the current scene when it names one. Otherwise nothing plays.
func region_music() -> void:
	if table == null or not is_inside_tree():
		return
	var scene: Node = get_tree().current_scene
	if scene == null:
		return
	var scene_name: String = String(scene.name)
	if table.themes.has(scene_name):
		music(StringName(String(table.themes[scene_name])))


## Play the theme mapped to region_name in table.themes through music(), crossfading from the
## active track and leaving an identical track running. Use this instead of relying on the scene
## name for test scenes, sub-areas, additively loaded regions, or differently named roots. Stops
## _ready's deferred scene-name lookup from overriding the choice. If table is null or has no
## entry for region_name, leaves the current music playing and pushes one warning per region.
func set_region(region_name: StringName) -> void:
	_region_explicit = true
	var key: String = String(region_name)
	if table == null or not table.themes.has(key):
		if not _warned_regions.has(region_name):
			_warned_regions[region_name] = true
			push_warning("NmgAudio: no theme for region %s" % region_name)
		return
	music(StringName(String(table.themes[key])))


func _auto_region_music() -> void:
	if _region_explicit:
		return
	region_music()


## Set the master, music, and sfx volumes (linear 0 to 1) on the Master, Music, and SFX buses, so
## all audio playing now changes level at once, and save them to settings_path.
func set_volumes(master_level: float, music_level: float, sfx_level: float) -> void:
	master_volume = clampf(master_level, 0.0, 1.0)
	music_volume = clampf(music_level, 0.0, 1.0)
	sfx_volume = clampf(sfx_level, 0.0, 1.0)
	_apply_bus_volumes()
	_save_volumes()


func _ensure_players() -> void:
	if not _music_players.is_empty():
		return
	var music_bus: StringName = _bus_if_present(MUSIC_BUS)
	for _index: int in range(MUSIC_PLAYERS):
		var player: AudioStreamPlayer = AudioStreamPlayer.new()
		player.bus = music_bus
		add_child(player)
		player.finished.connect(_on_music_finished.bind(player))
		player.tree_exiting.connect(_on_player_tree_exiting.bind(player))
		_music_players.append(player)
	_stinger_player = AudioStreamPlayer.new()
	_stinger_player.bus = _bus_if_present(SFX_BUS)
	add_child(_stinger_player)
	_stinger_player.finished.connect(_on_stinger_finished)
	_stinger_player.tree_exiting.connect(_on_player_tree_exiting.bind(_stinger_player))


func _bus_if_present(bus_name: StringName) -> StringName:
	return bus_name if AudioServer.get_bus_index(bus_name) >= 0 else MASTER_BUS


func _resolve_bus(bus_name: StringName) -> StringName:
	if AudioServer.get_bus_index(bus_name) >= 0:
		return bus_name
	_warn_missing_bus(bus_name)
	return MASTER_BUS


func _warn_missing_bus(bus_name: StringName) -> void:
	if not _warned_buses.has(bus_name):
		_warned_buses[bus_name] = true
		push_warning("NmgAudio: bus %s not found; falling back to %s" % [bus_name, MASTER_BUS])


func _apply_bus_volumes() -> void:
	_set_bus_volume(MASTER_BUS, master_volume)
	_set_bus_volume(MUSIC_BUS, music_volume)
	_set_bus_volume(SFX_BUS, sfx_volume)


func _set_bus_volume(bus_name: StringName, linear: float) -> void:
	var index: int = AudioServer.get_bus_index(bus_name)
	if index < 0:
		_warn_missing_bus(bus_name)
		return
	AudioServer.set_bus_volume_db(index, _db(linear))


static func _stop_and_free_player(player: AudioStreamPlayer3D) -> void:
	if not is_instance_valid(player):
		return
	if player.playing:
		player.stop()
	player.queue_free()


static func _make_looping(stream: AudioStream) -> AudioStream:
	var copy: AudioStream = stream.duplicate() as AudioStream
	if copy is AudioStreamWAV:
		var wav: AudioStreamWAV = copy as AudioStreamWAV
		if wav.loop_mode == AudioStreamWAV.LOOP_DISABLED:
			wav.loop_mode = AudioStreamWAV.LOOP_FORWARD
			wav.loop_begin = 0
			wav.loop_end = _wav_sample_count(wav)
	elif copy is AudioStreamOggVorbis:
		(copy as AudioStreamOggVorbis).loop = true
	elif copy is AudioStreamMP3:
		(copy as AudioStreamMP3).loop = true
	return copy


static func _wav_sample_count(wav: AudioStreamWAV) -> int:
	var channels: int = 2 if wav.stereo else 1
	if wav.format == AudioStreamWAV.FORMAT_8_BITS:
		return wav.data.size() / channels
	if wav.format == AudioStreamWAV.FORMAT_16_BITS:
		return wav.data.size() / (2 * channels)
	return roundi(wav.get_length() * wav.mix_rate)


func _path_for(sound_name: StringName) -> String:
	if table == null:
		return ""
	return String(table.sounds.get(String(sound_name), ""))


func _play_pooled(stream: AudioStream, pitch: float) -> void:
	var player: AudioStreamPlayer = _idle_player()
	player.stream = stream
	player.bus = _resolve_bus(SFX_BUS)
	player.volume_db = 0.0
	player.pitch_scale = pitch
	player.play()


func _idle_player() -> AudioStreamPlayer:
	for candidate: AudioStreamPlayer in _sfx_pool:
		if not candidate.playing:
			return candidate
	var player: AudioStreamPlayer = AudioStreamPlayer.new()
	add_child(player)
	player.tree_exiting.connect(_on_player_tree_exiting.bind(player))
	_sfx_pool.append(player)
	return player


func _jitter() -> float:
	return randf_range(1.0 - pitch_jitter, 1.0 + pitch_jitter)


func _music_target_db() -> float:
	return duck_db if _ducked else 0.0


func _refresh_music_volume(seconds: float) -> void:
	if _music_name.is_empty():
		return
	_fade(_music_players[_music_slot], _music_target_db(), seconds, false)


## Move player's volume to target_db over seconds, stopping it afterwards when stop_after is set. A
## new fade replaces the one already running on the player.
func _fade(player: AudioStreamPlayer, target_db: float, seconds: float, stop_after: bool) -> void:
	if _fades.has(player):
		var running: Tween = _fades[player]
		running.kill()
		_fades.erase(player)
	if seconds <= 0.0:
		player.volume_db = target_db
		if stop_after:
			player.stop()
		return
	var tween: Tween = create_tween()
	tween.tween_property(player, "volume_db", target_db, seconds)
	if stop_after:
		tween.tween_callback(player.stop)
	tween.finished.connect(_on_fade_finished.bind(player))
	_fades[player] = tween


func _on_fade_finished(player: AudioStreamPlayer) -> void:
	_fades.erase(player)


func _on_player_tree_exiting(player: Node) -> void:
	if not is_instance_valid(player):
		return
	if player is AudioStreamPlayer:
		var stream_player: AudioStreamPlayer = player as AudioStreamPlayer
		if stream_player.playing:
			_stopped_on_exit = true
			stream_player.stop()
		stream_player.stream = null
	elif player is AudioStreamPlayer3D:
		var player_3d: AudioStreamPlayer3D = player as AudioStreamPlayer3D
		if player_3d.playing:
			_stopped_on_exit = true
			player_3d.stop()
		player_3d.stream = null


func _has_playing_player() -> bool:
	for player: AudioStreamPlayer in _music_players:
		if is_instance_valid(player) and player.playing:
			return true
	if _stinger_player != null and is_instance_valid(_stinger_player) and _stinger_player.playing:
		return true
	for player: AudioStreamPlayer in _sfx_pool:
		if is_instance_valid(player) and player.playing:
			return true
	for child: Node in get_children():
		if child is AudioStreamPlayer3D and (child as AudioStreamPlayer3D).playing:
			return true
	return false


func _on_music_finished(player: AudioStreamPlayer) -> void:
	if _music_name.is_empty():
		return
	if player == _music_players[_music_slot] and player.stream != null:
		player.play()


func _on_stinger_finished() -> void:
	_ducked = false
	if _music_name.is_empty():
		return
	_refresh_music_volume(crossfade_seconds)


func _db(linear: float) -> float:
	if linear <= 0.0:
		return MIN_DB
	return maxf(linear_to_db(linear), MIN_DB)


func _load_volumes() -> bool:
	var config: ConfigFile = ConfigFile.new()
	if config.load(settings_path) != OK:
		return false
	if not config.has_section(VOLUMES_SECTION):
		return false
	master_volume = _saved_volume(config, "master", master_volume)
	music_volume = _saved_volume(config, "music", music_volume)
	sfx_volume = _saved_volume(config, "sfx", sfx_volume)
	return true


func _saved_volume(config: ConfigFile, key: String, fallback: float) -> float:
	return clampf(float(config.get_value(VOLUMES_SECTION, key, fallback)), 0.0, 1.0)


func _save_volumes() -> void:
	var config: ConfigFile = ConfigFile.new()
	config.load(settings_path)
	config.set_value(VOLUMES_SECTION, "master", master_volume)
	config.set_value(VOLUMES_SECTION, "music", music_volume)
	config.set_value(VOLUMES_SECTION, "sfx", sfx_volume)
	var error: Error = config.save(settings_path)
	if error != OK:
		push_warning("NmgAudio: could not save the volumes to %s (error %d)" % [settings_path, error])
