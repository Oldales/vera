package front

import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.strings
import com.notdxbi.dxbi.tv.phone.ui.library.LibraryCategory
import com.notdxbi.dxbi.tv.phone.ui.library.libraryCategoryNameProblem
import org.json.JSONArray
import org.json.JSONObject

// The other parts of the app (ios/Dxbi/Shared/SharedMore.swift)

internal fun Front.otherAsks(): Map<String, suspend (JSONObject) -> Any?> = mapOf(
    "allowed" to { o ->
        val who = viewer()
        pipeline.filterCandidates(o.optJSONArray("titles").objects(), rules.value, who, { it.optString("type") }, { it.optString("id") })
    },
    "avatarShows" to { o -> net.avatars.searchShows(o.optString("words")) },
    "avatarFaces" to { o -> net.avatars.charactersOf(o.optString("key"), o.optString("name")) },
    "categoryProblem" to { o ->
        libraryCategoryNameProblem(o.optString("name"), o.optJSONArray("others").strings().mapIndexed { i, name -> LibraryCategory("$i", name, emptyList()) })
    },
)

internal fun Front.otherListens(): Map<String, suspend (JSONObject, (Any) -> Unit) -> Unit> = mapOf(
    "skipTimes" to { o, each -> net.skip.fetchSegments(o.optString("type"), o.optString("id"), o.optString("videoId")) { each(JSONArray(it)) } },
)
