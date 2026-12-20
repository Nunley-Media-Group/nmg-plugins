extends SceneTree
## Reproduces quitting while NmgAudio is playing music, a crossfade, a pooled sfx, a positional
## sfx, and a stinger (#325 AC1, FR7). Run with --verbose by scripts/run-godot-tests.sh, which
## fails if exit output reports any leaked audio player, audio stream, or tween.

const NmgAudioScript: GDScript = preload("res://addons/nmg_game_dev/audio/nmg_audio.gd")
const NmgAudioTableScript: GDScript = preload("res://addons/nmg_game_dev/audio/nmg_audio_table.gd")


func _save_wav(sound_name: String) -> String:
	var stream: AudioStreamWAV = AudioStreamWAV.new()
	stream.format = AudioStreamWAV.FORMAT_16_BITS
	stream.mix_rate = 22050
	var data: PackedByteArray = PackedByteArray()
	data.resize(44100)
	stream.data = data
	var path: String = "user://nmg_audio_quit_%s.tres" % sound_name
	ResourceSaver.save(stream, path)
	return path


func _initialize() -> void:
	var table: Resource = NmgAudioTableScript.new()
	table.set("sounds", {
		"M1": _save_wav("M1"),
		"M2": _save_wav("M2"),
		"Sfx": _save_wav("Sfx"),
		"Pos": _save_wav("Pos"),
		"St": _save_wav("St"),
	})
	var audio: Node = NmgAudioScript.new()
	audio.set("table", table)
	audio.set("crossfade_seconds", 2.0)
	audio.set("settings_path", "user://nmg_audio_quit_unsaved.cfg")
	root.add_child(audio)
	call_deferred("_start_and_quit", audio)


func _start_and_quit(audio: Node) -> void:
	audio.music("M1")
	audio.music("M2")
	audio.sfx("Sfx")
	audio.sfx("Pos", Vector3(2, 0, 0))
	audio.stinger("St")
	await process_frame
	quit(0)
