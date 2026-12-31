import SwiftUI
import UIKit

/** Profile tab: viewer header with inline switcher, Android's Watching / App / Help / Account sections, and Support Vera */
struct ProfileView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var veraWho = false
    @State private var switcherOpen = false
    @State private var switchingId: String?
    @State private var askSignOut = false
    @State private var onScreen = false

    private var others: [Viewer] {
        guard let me = stremio.viewer else { return [] }
        return stremio.viewers.filter { $0.id != me.id }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                header
                    .padding(.top, VeraSpace.xxl)
                    .padding(.bottom, VeraSpace.xl)

                SettingsGroupHeading(title: "Watching", first: true)
                if stremio.veraMayOpenDownloads {
                    NavigationLink(value: Route.downloads) {
                        ProfileRow(icon: "arrow.down.circle", title: "Downloads", note: "Films and episodes saved to watch offline")
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.982))
                }
                NavigationLink(value: Route.stats) {
                    ProfileRow(icon: "chart.bar", title: "Your stats", note: "How long you've watched, what and when")
                }
                .buttonStyle(VeraPressStyle(scale: 0.982))

                SettingsGroupHeading(title: "App")
                NavigationLink(value: Route.settings) {
                    ProfileRow(icon: "gearshape", title: "Settings", note: "Look, Home, streams, player, subtitles and more")
                }
                .buttonStyle(VeraPressStyle(scale: 0.982))
                NavigationLink(value: Route.addons) {
                    ProfileRow(icon: "puzzlepiece.extension", title: "Addons", note: "Add, remove and order your addons")
                }
                .buttonStyle(VeraPressStyle(scale: 0.982))
                if stremio.account?.signedIn == true {
                    NavigationLink(value: Route.shareSetup) {
                        ProfileRow(
                            icon: "person.2.badge.plus",
                            title: "Share your setup",
                            note: stremio.profilesLane.shareNote ?? "Give someone your addons and Home, or use their code",
                            badge: "NEW"
                        )
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.982))
                }

                SettingsGroupHeading(title: "Help")
                NavigationLink(value: Route.setupWizard) {
                    ProfileRow(icon: "slider.horizontal.3", title: "Setup guide", note: "Addons, profiles, database keys and Lumi")
                }
                .buttonStyle(VeraPressStyle(scale: 0.982))
                if let signing = RefreshReminder.shared.signing, stremio.viewer?.kids != true {
                    Button {
                        VeraHaptics.tick()
                        RefreshReminder.shared.asked = true
                    } label: {
                        ProfileRow(
                            icon: "calendar.badge.clock",
                            title: "Keep Vera working",
                            note: "Refresh it in SideStore before \(RefreshRules.dayText(signing.expires, now: Date())), \(signing.expires.formatted(date: .omitted, time: .shortened))",
                            badge: RefreshReminder.shared.soon ? "SOON" : nil
                        )
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.982))
                }
                Button {
                    VeraHaptics.tick()
                    Task { await Updates.ask { stremio.show($0) } }
                } label: {
                    let newer = Updates.desk.newer
                    ProfileRow(
                        icon: "arrow.clockwise",
                        title: "Check for updates",
                        note: newer.map { "Vera \($0) is ready — tap to update" } ?? "Look for a new Vera now",
                        badge: newer != nil ? "UPDATE" : nil
                    )
                }
                .buttonStyle(VeraPressStyle(scale: 0.982))

                NavigationLink(value: Route.report) {
                    ProfileRow(icon: "ladybug", title: "Report a problem", note: "Send a note and recent errors to your configured sync server")
                }
                .buttonStyle(VeraPressStyle(scale: 0.982))

                if stremio.viewer?.kids == false {
                    SettingsGroupHeading(title: "Account")
                }
                if stremio.account?.signedIn == true {
                    if stremio.viewer?.kids == false {
                        Button("Sign Out") {
                            VeraHaptics.tick()
                            askSignOut = true
                        }
                        .buttonStyle(ProfileRowButtonStyle(icon: "rectangle.portrait.and.arrow.right", title: "Sign out", note: "The whole Stremio account, every profile"))
                        .accessibilityLabel("Sign out. The whole Stremio account, every profile")
                    }
                } else if stremio.viewer?.kids == false {
                    Button("Sign in") {
                        VeraHaptics.tick()
                        stremio.guest = false
                    }
                    .buttonStyle(ProfileRowButtonStyle(icon: "rectangle.portrait.and.arrow.right", title: "Sign in", note: "Your library, progress and addons on every device"))
                    .accessibilityLabel("Sign in. Your library, progress and addons on every device")
                }

                if stremio.viewer?.kids == false {
                    supportButton
                }

                Text("Vera \(Page.version) · Not affiliated with Stremio.")
                    .veraFont(.meta)
                    .foregroundStyle(Dx.quiet)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.top, VeraSpace.lg)
                    .padding(.bottom, VeraSpace.xxl)
            }
            .frame(maxWidth: 680, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .screenBackground()
        .safeAreaInset(edge: .top, spacing: 0) {
            Color.clear.frame(height: 0).background(Dx.ground.ignoresSafeArea(edges: .top))
        }
        .navigationTitle("Profile")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .navigationBar)
        .onAppear { onScreen = true }
        .onDisappear { onScreen = false }
        .onChange(of: stremio.viewer?.id) { _, _ in switcherOpen = false }
        .onChange(of: stremio.profilesLane.generation) { _, _ in
            switcherOpen = false
            askSignOut = false
        }
        .task(id: "\(stremio.profilesLane.generation):\(stremio.veraTag(stremio.viewer) ?? ""):\(stremio.account?.signedIn == true)") {
            await stremio.refreshShareNote()
        }
        .fullScreenCover(isPresented: $veraWho) { WhoIsWatchingView { veraWho = false }.environment(stremio) }
        .alert("Sign out?", isPresented: $askSignOut) {
            Button("Sign out", role: .destructive) { stremio.signOut() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This signs the whole Stremio account out of this phone, every profile. Downloads stay.")
        }
    }

    // MARK: - Header

    private var header: some View {
        VStack(spacing: VeraSpace.md) {
            if let me = stremio.viewer {
                ViewThatFits(in: .horizontal) {
                    switcherRow(me: me)
                    ScrollView(.horizontal) {
                        switcherRow(me: me)
                    }
                    .scrollIndicators(.hidden)
                }
                .padding(.horizontal, VeraSpace.gutter)

                let title = me.name.isEmpty ? (stremio.account?.signedIn == true ? "Signed in" : "Not signed in") : me.name
                VStack(spacing: VeraSpace.xs) {
                    Text(title)
                        .veraFont(.sheet)
                        .foregroundStyle(Dx.ivory)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, VeraSpace.gutter)
                    if me.kids {
                        Badge(text: "KIDS", tone: .quiet)
                    }
                }

                NavigationLink(value: Route.editProfile(id: me.id)) {
                    HStack(spacing: VeraSpace.xs + VeraSpace.hair) {
                        Image(systemName: "pencil")
                            .font(.system(size: 14, weight: .semibold))
                            .accessibilityHidden(true)
                        Text("Edit profile")
                            .veraFont(.control)
                    }
                    .foregroundStyle(Dx.text)
                    .padding(.horizontal, VeraSpace.md)
                    .frame(minHeight: VeraSize.touch)
                    .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.95))
            } else {
                Image(systemName: "person.crop.circle")
                    .font(.system(size: 64, weight: .regular))
                    .foregroundStyle(Dx.muted)
                    .frame(width: 72, height: 72)
                    .accessibilityHidden(true)
                Text(stremio.account?.signedIn == true ? "Signed in" : "Not signed in")
                    .veraFont(.sheet)
                    .foregroundStyle(Dx.ivory)
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func switcherRow(me: Viewer) -> some View {
        HStack(spacing: 0) {
            Button {
                VeraHaptics.tick()
                if others.isEmpty {
                    veraWho = true
                } else {
                    withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.move))) {
                        switcherOpen.toggle()
                    }
                }
            } label: {
                ViewerFace(viewer: me, size: 72)
                    .padding(VeraSpace.xs)
                    .frame(width: 80, height: 80)
                    .overlay(Circle().strokeBorder(switcherOpen ? Dx.text : Dx.accent, lineWidth: 2.5))
            }
            .buttonStyle(VeraPressStyle(scale: 0.95))
            .accessibilityLabel(others.isEmpty ? "\(me.name). Add a profile" : "\(me.name). Switch profile")
            .accessibilityValue(others.isEmpty ? "" : (switcherOpen ? "Profiles shown" : "Profiles hidden"))

            if switcherOpen && !others.isEmpty {
                HStack(spacing: VeraSpace.md) {
                    ForEach(others) { other in
                        Button {
                            VeraHaptics.tick()
                            chooseInline(other)
                        } label: {
                            VStack(spacing: VeraSpace.xs) {
                                ZStack {
                                    ViewerFace(viewer: other, size: 56)
                                    if switchingId == other.id {
                                        ProgressView().tint(Dx.text)
                                    }
                                }
                                Text(other.name)
                                    .veraFont(.meta)
                                    .foregroundStyle(Dx.muted)
                                    .lineLimit(1)
                            }
                            .padding(.top, VeraSpace.lg)
                            .frame(width: 64)
                        }
                        .buttonStyle(VeraPressStyle(scale: 0.95))
                        .disabled(switchingId != nil)
                        .accessibilityLabel("Switch to \(other.name)")
                    }

                    Button {
                        VeraHaptics.tick()
                        veraWho = true
                    } label: {
                        VStack(spacing: VeraSpace.xs) {
                            Image(systemName: "person.2")
                                .font(.system(size: 20, weight: .medium))
                                .foregroundStyle(Dx.muted)
                                .frame(width: 56, height: 56)
                                .overlay(Circle().strokeBorder(Dx.borderStrong, lineWidth: 1.5))
                            Text("Manage")
                                .veraFont(.meta)
                                .foregroundStyle(Dx.muted)
                                .lineLimit(1)
                        }
                        .padding(.top, VeraSpace.lg)
                        .frame(width: 64)
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.95))
                    .accessibilityLabel("Manage profiles")
                }
                .padding(.leading, VeraSpace.lg)
                .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .trailing)))
            }
        }
    }

    private var supportButton: some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.control)
        return HStack {
            Spacer()
            Button {
                VeraHaptics.tick()
                if let url = URL(string: SettingsCatalog.supportUrl) {
                    UIApplication.shared.open(url)
                }
            } label: {
                HStack(spacing: VeraSpace.sm) {
                    Image(systemName: "sparkles")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Dx.amber)
                        .accessibilityHidden(true)
                    Text("Support Vera")
                        .veraFont(.control)
                        .foregroundStyle(Dx.text)
                }
                .padding(.horizontal, VeraSpace.xl)
                .padding(.vertical, VeraSpace.md)
                .frame(minHeight: VeraSize.touch)
                .background(Dx.surface, in: shape)
                .overlay(shape.strokeBorder(Dx.borderStrong, lineWidth: 1.25))
                .contentShape(shape)
            }
            .buttonStyle(VeraPressStyle(scale: 0.96))
            .accessibilityHint("Opens Ko-fi in browser")
            Spacer()
        }
        .padding(.top, VeraSpace.xl)
        .padding(.bottom, VeraSpace.sm)
    }

    private func chooseInline(_ viewer: Viewer) {
        guard switchingId == nil else { return }
        switchingId = viewer.id
        let signOutSeq = stremio.veraSignOutSeq
        Task {
            let r = await stremio.veraChooseViewer(viewer.id, pin: nil)
            switchingId = nil
            if r?.bool("ok") == true {
                switcherOpen = false
            } else if onScreen, signOutSeq == stremio.veraSignOutSeq {
                // PIN required or switch blocked: open Who's watching to prompt cleanly. (An answer can take 40 s: not over
                // another tab or page, or once someone signed out)
                veraWho = true
            }
        }
    }
}

/** One flat row on the Profile tab (matches Android's Line in ProfileScreen.kt) */
private struct ProfileRow: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var icon: String
    var title: String
    var note: String?
    var badge: String?

    var body: some View {
        let titleRow = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.xs))
            : AnyLayout(HStackLayout(spacing: VeraSpace.sm))
        HStack(spacing: VeraSpace.lg) {
            Image(systemName: icon)
                .font(.system(size: 20, weight: .regular))
                .foregroundStyle(Dx.muted)
                .frame(width: 24, height: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                titleRow {
                    Text(title)
                        .veraFont(.control)
                        .foregroundStyle(Dx.text)
                        .fixedSize(horizontal: false, vertical: true)
                    if let badge {
                        Badge(text: badge, tone: .filled)
                    }
                }
                if let note, !note.isEmpty {
                    Text(note)
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.right")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Dx.quiet)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.vertical, VeraSpace.md + VeraSpace.xs)
        .frame(minHeight: 56)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

/** ButtonStyle wrapper so Account buttons keep ProfileRow's exact Android appearance */
private struct ProfileRowButtonStyle: ButtonStyle {
    var icon: String
    var title: String
    var note: String

    func makeBody(configuration: Configuration) -> some View {
        ProfileRow(icon: icon, title: title, note: note)
            .scaleEffect(configuration.isPressed ? 0.982 : 1)
            .animation(VeraMotion.out(VeraMotion.press), value: configuration.isPressed)
    }
}
