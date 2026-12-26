import SwiftUI

/** Stremio's own player settings, and where videos play */
struct PlaybackSettingsView: View {
    @Environment(Stremio.self) private var stremio
    @State private var server = ""

    var body: some View {
        @Bindable var stremio = stremio
        let settings = stremio.profileSettings
        VeraList {
            if stremio.viewer?.kids == false {
                Section {
                    Picker("Play videos in", selection: $stremio.otherApp) {
                        Text("Vera").tag(String?.none)
                        ForEach(OtherApp.all) { app in Text(app.name + (app.installed ? "" : " (not installed)")).tag(String?.some(app.id)) }
                    }
                } footer: {
                    SectionNote("Vera's player plays almost anything. Another app keeps no watch progress in Stremio.")
                }
            }
            VeraSection("Languages") {
                LanguagePicker(title: "Audio", value: settings.string("audioLanguage")) { stremio.updateSettings(["audioLanguage": $0]) }
                LanguagePicker(title: "Subtitles", value: settings.string("subtitlesLanguage")) { stremio.updateSettings(["subtitlesLanguage": $0]) }
            }
            if stremio.viewer?.kids == false {
                Section {
                    TextField(
                        "Streaming server URL",
                        text: $server,
                        prompt: Text(verbatim: "http://192.168.1.10:11470").foregroundStyle(Dx.quiet)
                    )
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .onSubmit { stremio.updateSettings(["streamingServerUrl": server]) }
                        .onAppear { server = settings.string("streamingServerUrl") }
                } header: {
                    SectionTitle("Streaming server")
                } footer: {
                    SectionNote("Torrents need Stremio (or Vera) running on a computer: put its address here. Debrid streams play without one.")
                }
            }
        }
        .navigationTitle("Playback")
    }
}

private struct LanguagePicker: View {
    var title: String
    var value: String
    var onPick: (String) -> Void
    private static let languages: [(String, String)] = [
        ("eng", "English"), ("spa", "Spanish"), ("fre", "French"), ("ger", "German"), ("ita", "Italian"), ("por", "Portuguese"),
        ("ara", "Arabic"), ("urd", "Urdu"), ("hin", "Hindi"), ("tur", "Turkish"), ("rus", "Russian"), ("jpn", "Japanese"),
        ("kor", "Korean"), ("chi", "Chinese"), ("dut", "Dutch"), ("pol", "Polish"), ("swe", "Swedish"), ("per", "Persian"),
    ]
    var body: some View {
        Picker(title, selection: Binding(get: { value }, set: onPick)) {
            if !Self.languages.contains(where: { $0.0 == value }) { Text(value.isEmpty ? "Default" : value).tag(value) }
            ForEach(Self.languages, id: \.0) { Text($0.1).tag($0.0) }
        }
    }
}
