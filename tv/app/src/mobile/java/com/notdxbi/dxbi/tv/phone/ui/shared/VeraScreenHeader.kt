package com.notdxbi.dxbi.tv.phone.ui.shared

// Vera (UX audit D6): one screen header. A 56 dp row,
// a 48 dp leading slot (Back, Lumi on Home, the dot on Library) so the title starts 56 dp in, the title in Bricolage
// 600 21.4 (VeraScreenTitleStyle) on the 74 dp cap line under the status bar, and the actions at the end, the last one
// centred near x 380. Home's welcome line and Library's title use it; the pushed screens' ScreenTitle already lands on
// the same lines. Search keeps its field and the title page its hero: those aren't headers.

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.Dx

/** The header row's height */
val VERA_HEADER_ROW = 56.dp

/** Where the title starts: after a 48 dp leading slot 4 dp in, and 4 dp more */
val VERA_HEADER_TITLE_X = 56.dp

/** The title's size, Bricolage 600 (the folded Search and Library titles scale their 28 sp heading to it) */
const val VERA_HEADER_TITLE_SP = 21.4f

/**
 * The screen header: [leading] in a 48 dp slot (none: the title starts on the 20 dp gutter), the title, then [actions]
 * with 8 dp after them. [title] as text is a TalkBack heading; [titleContent] draws something else in its place
 * (Home's welcome line, which moves on its own clock).
 */
@Composable
fun VeraScreenHeader(
    title: String?,
    modifier: Modifier = Modifier,
    leading: (@Composable BoxScope.() -> Unit)? = null,
    titleContent: (@Composable BoxScope.() -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
) {
    // (taller with a large font rather than cutting the title)
    Row(
        modifier.fillMaxWidth().heightIn(min = VERA_HEADER_ROW)
            .padding(start = if (leading != null) VeraSpace.xs else VeraSpace.gutter, end = VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leading != null) {
            Box(Modifier.size(VeraSize.touch), contentAlignment = Alignment.Center, content = leading)
            Spacer(Modifier.width(VERA_HEADER_TITLE_X - VeraSpace.xs - VeraSize.touch))
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (titleContent != null) titleContent()
            else if (title != null) Text(
                title, style = VeraScreenTitleStyle(), color = Dx.Text, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.semantics { heading() },
            )
        }
        actions()
    }
}
