package com.notdxbi.dxbi.tv.tvui.settings

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.notdxbi.dxbi.tv.BuildConfig
import com.notdxbi.dxbi.tv.phone.Addon
import com.notdxbi.dxbi.tv.phone.Setting
import com.notdxbi.dxbi.tv.phone.ui.library.VeraLibraryCategories
import com.notdxbi.dxbi.tv.phone.ui.library.VeraLibraryMemory
import com.notdxbi.dxbi.tv.phone.ui.settings.nameOf
import com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.LocalTvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvColumn
import com.notdxbi.dxbi.tv.tvui.focus.TvLand
import com.notdxbi.dxbi.tv.tvui.focus.TvOver
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvRowOf
import com.notdxbi.dxbi.tv.tvui.parts.TvDrawer
import com.notdxbi.dxbi.tv.tvui.parts.TvHairline
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvLine
import com.notdxbi.dxbi.tv.tvui.parts.TvOnPhone
import com.notdxbi.dxbi.tv.tvui.parts.TvReadCategories
import com.notdxbi.dxbi.tv.tvui.px
import com.notdxbi.dxbi.tv.tvui.screens.TvPinDialog
import kotlinx.coroutines.CancellationException
import org.json.JSONObject

/** Right-side choice drawer for any `select` setting (languages, accent, quality, subtitle style, etc.). */
internal class TvPickDrawer(
    val setting: Setting,
    val onPick: (Any?) -> Unit,
) : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = PickDrawer(key, leaving, this)
}

@Composable
private fun PickDrawer(key: Int, leaving: Boolean, drawer: TvPickDrawer) {
    val host = LocalTvHost.current
    val options = remember(drawer.setting) { tvPickOptions(drawer.setting) }
    val activeIdx = remember(options, drawer.setting.value) {
        options.indexOfFirst { sameChoice(it.first, drawer.setting.value) }.coerceAtLeast(0)
    }
    val title = remember(drawer.setting) { tvAdaptText(nameOf(drawer.setting)) }
    val sub = remember(drawer.setting) { drawer.setting.description.takeIf { it.isNotBlank() }?.let(::tvAdaptText) }
    val long = options.size > 12

    TvPlace(key, start = if (options.isNotEmpty()) "pk-$activeIdx" else "pk-empty") {
        TvDrawer(leaving, host::close, title = title, sub = sub, long = long) {
            if (options.isEmpty()) {
                TvCluster("pk", TvAxis.Y) {
                    TvLine("pk-empty", "No options available", host::close)
                }
            } else if (long) {
                val indexed = remember(options) { options.withIndex().toList() }
                val of = remember(indexed, activeIdx) {
                    TvRowOf("pk", indexed, selected = "pk-$activeIdx") { it.index.toString() }
                }
                TvColumn(
                    id = "pk-col",
                    land = TvLand.Within(20.px, 20.px),
                    padding = PaddingValues(start = 48.px, end = 48.px, top = 6.px, bottom = 60.px),
                ) {
                    lines(of) { item, id ->
                        val chosen = item.index == activeIdx
                        TvLine(
                            id = id,
                            text = item.value.second,
                            press = { drawer.onPick(item.value.first); host.close() },
                            mark = TvIcons.Check.takeIf { chosen },
                            selected = chosen,
                        )
                    }
                }
            } else {
                TvCluster("pk", TvAxis.Y) {
                    options.forEachIndexed { idx, (value, label) ->
                        val chosen = idx == activeIdx
                        TvLine(
                            id = "pk-$idx",
                            text = label,
                            press = { drawer.onPick(value); host.close() },
                            mark = TvIcons.Check.takeIf { chosen },
                            selected = chosen,
                        )
                    }
                }
            }
        }
    }
}

private fun sameChoice(a: Any?, b: Any?): Boolean = when {
    a == b -> true
    a is Number && b is Number -> a.toLong() == b.toLong()
    a is String && b is String -> a.equals(b, ignoreCase = true)
    else -> false
}

/** Right-side drawer listing Library categories; creating/renaming delegates to the phone via QR. */
internal data class TvEditCategoriesDrawer(val viewerId: String?) : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = EditCategoriesDrawer(key, leaving, viewerId)
}

@Composable
private fun EditCategoriesDrawer(key: Int, leaving: Boolean, viewerId: String?) {
    val host = LocalTvHost.current
    val read = TvReadCategories(viewerId)
    val kept by VeraLibraryCategories.state.collectAsState()
    val all = kept.takeIf { it.viewer == viewerId }?.list.orEmpty()
    val library = remember(viewerId) { VeraLibraryMemory.all(viewerId)?.mapTo(HashSet()) { it.optString("id") } }
    val there = kept.viewer == viewerId
    val startId = when {
        all.isNotEmpty() -> "c-0"
        !there -> "c-wait"
        else -> "c-n"
    }

    TvPlace(key, start = startId) {
        TvDrawer(leaving, host::close, title = "Edit categories", sub = "Names are easier to type on your phone") {
            TvCluster("sm", TvAxis.Y) {
                all.forEachIndexed { i, cat ->
                    val count = cat.ids.count { library == null || it in library }
                    val countText = if (count == 1) "1 title" else "$count titles"
                    TvLine(
                        id = "c-$i",
                        text = cat.name,
                        press = {
                            host.open(
                                TvOnPhone(
                                    "Edit ${cat.name}",
                                    "In Vera on your phone, open Settings, then Library, then Edit categories. Changes show up here.",
                                ),
                            )
                        },
                        icon = TvIcons.Category,
                        sub = countText,
                    )
                }
                if (!there) {
                    TvLine(
                        id = "c-wait",
                        text = if (read.failed) "Try again" else "Loading your categories…",
                        press = read.again,
                        sub = if (read.failed) "Couldn't load your categories." else null,
                        icon = TvIcons.Undo.takeIf { read.failed },
                    )
                } else if (all.isEmpty()) {
                    TvText(
                        "You don't have any categories yet. Make one on your phone and it will show up here.",
                        TvType.ui(21),
                        TvColour.Text2,
                        Modifier.padding(start = 18.px, end = 18.px, bottom = 14.px),
                    )
                }
                if (all.isNotEmpty()) TvHairline(Modifier.padding(horizontal = 22.px, vertical = 10.px))
                TvLine(
                    id = "c-n",
                    text = "New category",
                    press = {
                        host.open(
                            TvOnPhone(
                                "Make it on your phone",
                                "In Vera on your phone, open Settings, then Library, then Edit categories. It shows up here.",
                            ),
                        )
                    },
                    icon = TvIcons.Add,
                )
            }
        }
    }
}

/** Right-side drawer for one installed addon (Configure via QR, Uninstall with confirmation). */
internal data class TvAddonDrawer(val addon: Addon) : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = AddonDrawer(key, leaving, addon)
}

@Composable
private fun AddonDrawer(key: Int, leaving: Boolean, addon: Addon) {
    val host = LocalTvHost.current
    val canRemove = tvCanUninstallAddon(addon.installed, addon.protected)
    val startId = when {
        addon.configurable -> "ad-c"
        canRemove -> "ad-x"
        else -> "ad-info"
    }
    val sub = remember(addon) {
        val base = tvAddonSubtitle(addon)
        addon.description.trim().takeIf { it.isNotBlank() }?.let { "$base · $it" } ?: base
    }

    TvPlace(key, start = startId) {
        TvDrawer(leaving, host::close, title = addon.name, sub = sub) {
            TvCluster("sm", TvAxis.Y) {
                if (addon.configurable) {
                    TvLine(
                        id = "ad-c",
                        text = "Configure on your phone",
                        press = {
                            // Never encode addon transport/configure URLs in a QR (they may carry debrid or API keys)
                            host.open(
                                TvOnPhone(
                                    "Finish on your phone",
                                    "In Vera on your phone, open Profile, then Addons, then Configure on ${addon.name}. This TV updates as soon as you're done.",
                                ),
                            )
                        },
                        icon = TvIcons.Qr,
                    )
                }
                if (addon.configurable && canRemove) {
                    TvHairline(Modifier.padding(horizontal = 22.px, vertical = 10.px))
                }
                if (canRemove) {
                    TvLine(
                        id = "ad-x",
                        text = "Uninstall",
                        press = { host.open(TvUninstallAddonDrawer(addon)) },
                        icon = TvIcons.Close,
                        bad = true,
                    )
                }
                if (!addon.configurable && !canRemove) {
                    TvLine(
                        id = "ad-info",
                        text = "Built-in addon",
                        press = host::close,
                        sub = "This addon can't be removed.",
                        icon = TvIcons.Info,
                    )
                }
            }
        }
    }
}

/** Confirmation drawer before uninstalling an addon. */
internal data class TvUninstallAddonDrawer(val addon: Addon) : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = UninstallAddonDrawer(key, leaving, addon)
}

@Composable
private fun UninstallAddonDrawer(key: Int, leaving: Boolean, addon: Addon) {
    val shell = LocalTvShell.current
    val host = shell.host
    val stremio = shell.stremio
    var busy by remember { mutableStateOf(false) }

    TvPlace(key, start = "un-no") {
        TvDrawer(
            leaving = leaving,
            out = host::close,
            title = "Uninstall ${addon.name}?",
            sub = "Its catalogs and streams will be gone from Vera on all your devices.",
        ) {
            TvCluster("un", TvAxis.Y) {
                TvLine("un-no", "Keep addon", host::close)
                TvLine(
                    id = "un-yes",
                    text = if (busy) "Uninstalling…" else "Uninstall",
                    press = {
                        if (busy) return@TvLine
                        busy = true
                        // Close confirmation and parent addon drawer together, finish uninstall off-layer
                        host.update(host.nav.close().close())
                        shell.finish {
                            val err = try {
                                stremio.uninstall(addon)
                            } catch (e: Exception) {
                                if (e is CancellationException) throw e
                                "Couldn't uninstall ${addon.name}."
                            }
                            if (err == null) {
                                stremio.loadAddons()
                                shell.say("Uninstalled ${addon.name}")
                            } else {
                                shell.say(err)
                            }
                        }
                    },
                    icon = TvIcons.Close,
                    bad = true,
                )
            }
        }
    }
}

/** Right-side Sign out drawer (Scene 17 About → Sign out, matching `settings-signout.png`). */
internal data object TvSignOutDrawer : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = SignOutDrawer(key, leaving)
}

@Composable
private fun SignOutDrawer(key: Int, leaving: Boolean) {
    val shell = LocalTvShell.current
    val host = shell.host
    val stremio = shell.stremio

    TvPlace(key, start = "so-n") {
        TvDrawer(
            leaving = leaving,
            out = host::close,
            title = "Sign out?",
            sub = "Your library stays with your account.",
        ) {
            TvCluster("so", TvAxis.Y) {
                TvLine("so-n", "Stay signed in", host::close)
                TvLine(
                    id = "so-y",
                    text = "Sign out",
                    press = {
                        host.close()
                        stremio.signOut()
                    },
                    icon = TvIcons.SignOut,
                    bad = true,
                )
            }
        }
    }
}

/** Parental PIN dialog used when Settings or Sign out is locked in Kids mode. */
internal class TvSettingsPinDialog(
    val why: String,
    val onUnlocked: () -> Unit,
) : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = SettingsPinDialog(key, leaving, this)
}

@Composable
private fun SettingsPinDialog(key: Int, leaving: Boolean, dialog: TvSettingsPinDialog) {
    val shell = LocalTvShell.current
    val host = shell.host
    val stremio = shell.stremio
    var problem by remember { mutableStateOf<String?>(null) }
    var checking by remember { mutableStateOf(false) }

    TvPinDialog(
        key = key,
        leaving = leaving,
        title = "Parental PIN",
        why = dialog.why,
        problem = problem,
        busy = checking,
        autoSubmitLength = null,
        onDismiss = host::close,
        onClearProblem = { problem = null },
        onProblem = { problem = it },
        onSubmit = { pin ->
            if (checking) return@TvPinDialog
            checking = true
            problem = null
            shell.finish {
                val answer = try {
                    stremio.veraUnlock(pin)
                } catch (e: Exception) {
                    if (e is CancellationException) throw e
                    null
                }
                checking = false
                if (answer?.optBoolean("ok") == true) {
                    host.close()
                    dialog.onUnlocked()
                } else {
                    problem = veraPinLockoutMessage(answer) ?: "That isn't the parental PIN."
                }
            }
        },
    )
}

/** Right-side drawer for sending redacted problem diagnostics from this TV. */
internal data object TvReportDrawer : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = ReportDrawer(key, leaving)
}

@Composable
private fun ReportDrawer(key: Int, leaving: Boolean) {
    val shell = LocalTvShell.current
    val host = shell.host
    val stremio = shell.stremio
    var preview by remember { mutableStateOf<JSONObject?>(null) }
    var loading by remember { mutableStateOf(true) }
    var sending by remember { mutableStateOf(false) }
    var code by remember { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        loading = true
        val got = try {
            stremio.veraReportPreview("", "")
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            null
        }
        loading = false
        val failed = got?.optString("failed").orEmpty()
        if (got == null || failed.isNotEmpty()) {
            problem = failed.ifEmpty { "Couldn't preview the report." }
        } else {
            preview = got
        }
    }

    val startId = when {
        code != null -> "rp-done"
        preview != null -> "rp-send"
        else -> "rp-cancel"
    }

    TvPlace(key, start = startId) {
        TvDrawer(
            leaving = leaving,
            out = host::close,
            title = if (code != null) "Report sent" else "Report a problem",
            sub = when {
                code != null -> "Thanks! Your report code is $code."
                loading -> "Preparing recent diagnostics…"
                problem != null -> problem
                else -> "Sends recent errors from this TV to your configured sync server."
            },
        ) {
            // Keep interactive actions at the top of the drawer so they are always visible and focusable
            TvCluster("rp", TvAxis.Y) {
                if (code != null) {
                    TvLine("rp-done", "Done", host::close, icon = TvIcons.Check)
                } else {
                    val draft = preview
                    if (draft != null) {
                        TvLine(
                            id = "rp-send",
                            text = if (sending) "Sending…" else "Send report",
                            press = {
                                if (sending) return@TvLine
                                sending = true
                                problem = null
                                shell.finish {
                                    val res = stremio.report("", draft.optString("draftId"))
                                    sending = false
                                    res.onSuccess { code = it }
                                        .onFailure { problem = it.message ?: "Couldn't send the report. Try again in a moment." }
                                }
                            },
                            icon = TvIcons.Check,
                        )
                    }
                    TvLine(
                        id = "rp-phone",
                        text = "Write a note on your phone",
                        press = {
                            host.open(
                                TvOnPhone(
                                    "Finish on your phone",
                                    "In Vera on your phone, open Profile, then Report a problem to write a detailed note.",
                                ),
                            )
                        },
                        icon = TvIcons.Qr,
                    )
                    TvLine("rp-cancel", "Cancel", host::close, icon = TvIcons.Close)
                }
            }
            if (code == null && preview != null) {
                TvText(
                    "Includes Vera ${BuildConfig.VERSION_NAME} and redacted recent TV errors.",
                    TvType.ui(20),
                    TvColour.Text2,
                    Modifier.padding(start = 18.px, end = 18.px, top = 16.px),
                    maxLines = 2,
                )
            }
        }
    }
}
