import SwiftUI

/** The first screen until they sign in (or choose to go without an account) */
struct WelcomeView: View {
    @Environment(Stremio.self) private var stremio
    @State private var email = ""
    @State private var password = ""
    @State private var busy = false
    @State private var problem: String?

    var body: some View {
        ScrollView {
            VStack(spacing: VeraSpace.lg) {
                Wordmark(size: 72).padding(.top, 80)
                Text("Sign in with your Stremio account.\nYour addons, library and progress come with it.")
                    .multilineTextAlignment(.center)
                    .foregroundStyle(Dx.secondary)
                VStack(spacing: VeraSpace.md) {
                    TextField("Email", text: $email)
                        .textContentType(.username)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .veraField()
                    SecureField("Password", text: $password)
                        .textContentType(.password)
                        .veraField()
                        .onSubmit(signIn)
                }
                .padding(.top, VeraSpace.xl)
                if let problem { Text(problem).veraFont(.small).foregroundStyle(Dx.danger).multilineTextAlignment(.center) }
                VeraButton(label: busy ? "Signing In…" : "Sign In", icon: "person.fill", kind: .primary, wide: true) { signIn() }
                    .disabled(busy || email.isEmpty || password.isEmpty || !stremio.ready)
                if !stremio.ready {
                    Label("Starting Stremio…", systemImage: "hourglass").veraFont(.meta).foregroundStyle(Dx.quiet)
                }
                Button("Continue Without an Account") { continueAsGuest() }
                    .disabled(busy)
                    .veraFont(.control)
                    .frame(minHeight: VeraSize.touch)
                Link("Create a Stremio account", destination: URL(string: "https://www.stremio.com/register")!)
                    .veraFont(.small)
                    .foregroundStyle(Dx.text)
                    .underline()
            }
            .frame(maxWidth: 420)
            .padding(.horizontal, VeraSpace.section)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .screenBackground()
    }

    private func signIn() {
        busy = true
        problem = nil
        Task {
            problem = await stremio.signIn(email: email.trimmingCharacters(in: .whitespaces), password: password)
            busy = false
        }
    }

    private func continueAsGuest() {
        busy = true
        problem = nil
        Task {
            problem = await stremio.continueAsGuest()
            busy = false
        }
    }
}
