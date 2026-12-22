package com.notdxbi.dxbi.tv.phone.ui.detail

/** What the Download button shows and does: the film's or next episode's download, if any */
class VeraFilmDownload(val item: com.notdxbi.dxbi.tv.Downloads.Item?, val busy: String?, val start: () -> Unit)
