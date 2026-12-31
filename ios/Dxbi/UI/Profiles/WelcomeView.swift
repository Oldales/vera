import SwiftUI
import UIKit

/** The first screen until they sign in (or choose to go without an account), matching Android's `SignInScreen` */
struct WelcomeView: View {
    @Environment(Stremio.self) private var stremio
    @State private var email = ""
    @State private var password = ""
    @State private var showPassword = false
    @State private var busy = false
    @State private var problem: String?

    private var canSignIn: Bool {
        !busy && !email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !password.isEmpty && stremio.ready
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: VeraSpace.lg) {
                LumiMark(symbol: "sparkles")
                    .padding(.top, VeraSpace.xxxl)

                Wordmark(size: 52)

                VStack(alignment: .leading, spacing: VeraSpace.xs) {
                    Text("Sign in")
                        .veraFont(.screen)
                        .foregroundStyle(Dx.ivory)
                        .accessibilityAddTraits(.isHeader)
                    Text("With your Stremio account: your addons, library and progress come with it.")
                        .veraFont(.body)
                        .foregroundStyle(Dx.muted)
                }

                VStack(spacing: VeraSpace.md) {
                    TextField("Email", text: $email)
                        .textContentType(.username)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .veraField()
                        .accessibilityLabel("Email")

                    HStack(spacing: VeraSpace.sm) {
                        Group {
                            if showPassword {
                                TextField("Password", text: $password)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                            } else {
                                SecureField("Password", text: $password)
                            }
                        }
                        .textContentType(.password)
                        .onSubmit { if canSignIn { signIn() } }

                        Button {
                            VeraHaptics.tick()
                            showPassword.toggle()
                        } label: {
                            Image(systemName: showPassword ? "eye.slash" : "eye")
                                .font(.system(size: 16, weight: .medium))
                                .foregroundStyle(Dx.muted)
                                .frame(width: VeraSize.touch, height: VeraSize.touch)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(showPassword ? "Hide password" : "Show password")
                    }
                    .padding(.leading, VeraSpace.lg)
                    .padding(.trailing, VeraSpace.xs)
                    .frame(minHeight: VeraSize.button)
                    .background(Dx.raised, in: .rect(cornerRadius: VeraRadius.control))
                    .overlay(RoundedRectangle(cornerRadius: VeraRadius.control).strokeBorder(Dx.border))

                    HStack {
                        Spacer()
                        Button {
                            VeraHaptics.tick()
                            openPasswordReset()
                        } label: {
                            Text("Forgot password?")
                                .veraFont(.small)
                                .foregroundStyle(Dx.muted)
                                .frame(minHeight: VeraSize.touch)
                                .contentShape(.rect)
                        }
                        .buttonStyle(VeraPressStyle())
                    }
                }
                .padding(.top, VeraSpace.xs)

                if let problem {
                    Text(problem)
                        .veraFont(.small)
                        .foregroundStyle(Dx.danger)
                }

                VeraButton(label: busy ? "Signing In…" : "Sign In", kind: .primary, wide: true) { signIn() }
                    .disabled(!canSignIn)

                if !stremio.ready {
                    Label("Starting Stremio…", systemImage: "hourglass")
                        .veraFont(.meta)
                        .foregroundStyle(Dx.quiet)
                }

                VStack(alignment: .leading, spacing: VeraSpace.sm) {
                    if let registerURL = URL(string: "https://www.stremio.com/register") {
                        Link("No account yet? Create a free Stremio account", destination: registerURL)
                            .veraFont(.control)
                            .foregroundStyle(Dx.muted)
                            .frame(minHeight: VeraSize.touch, alignment: .leading)
                    }

                    Button("Continue Without an Account") { continueAsGuest() }
                        .disabled(busy)
                        .veraFont(.control)
                        .foregroundStyle(Dx.quiet)
                        .frame(minHeight: VeraSize.touch, alignment: .leading)
                }
                .padding(.top, VeraSpace.xs)
            }
            .frame(maxWidth: 420, alignment: .leading)
            .padding(.horizontal, VeraSpace.xxl)
            .padding(.bottom, VeraSpace.xxxl)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .screenBackground()
        .onDisappear {
            password = ""
            showPassword = false
        }
    }

    private func openPasswordReset() {
        guard let url = ProfilePolicy.passwordResetURL(email: email) else {
            problem = ProfilePolicy.resetNeedsEmail
            UIAccessibility.post(notification: .announcement, argument: ProfilePolicy.resetNeedsEmail)
            return
        }
        problem = nil
        UIApplication.shared.open(url)
    }

    private func signIn() {
        guard canSignIn else { return }
        busy = true
        problem = nil
        let typedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        let typedPassword = password
        SetupStore.shared.noteEnteredFromSignIn()
        Task {
            let err = await stremio.signIn(email: typedEmail, password: typedPassword)
            if err != nil { SetupStore.shared.clearJustEntered() }
            busy = false
            problem = err
            if err == nil {
                password = ""
                showPassword = false
            } else if let err {
                UIAccessibility.post(notification: .announcement, argument: err)
            }
        }
    }

    private func continueAsGuest() {
        busy = true
        problem = nil
        SetupStore.shared.noteEnteredFromSignIn()
        Task {
            problem = await stremio.continueAsGuest()
            if problem != nil { SetupStore.shared.clearJustEntered() }
            busy = false
        }
    }
}
