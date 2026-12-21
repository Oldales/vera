package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * A request that is acted on once: [send] marks it waiting, [take] answers true once and clears it. Unlike a
 * counter read as "more than 0", a screen built again after a rotation or a font-size change finds nothing
 * waiting and doesn't act on an old request again (UX audit #3: Who's watching reopened after each change).
 */
class VeraOnce {
    private val pending = MutableStateFlow(0)

    /** Changes on each [send] and [take]: collect it to know when to try [take] */
    val waiting: StateFlow<Int> = pending.asStateFlow()

    fun send() {
        while (true) {
            val n = pending.value
            if (pending.compareAndSet(n, n + 1)) return
        }
    }

    /** True once for any number of [send]s since the last take */
    fun take(): Boolean {
        while (true) {
            val n = pending.value
            if (n == 0) return false
            if (pending.compareAndSet(n, 0)) return true
        }
    }
}
