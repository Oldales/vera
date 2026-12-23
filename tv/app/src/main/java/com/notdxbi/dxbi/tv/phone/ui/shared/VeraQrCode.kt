package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import kotlin.math.round

/** A QR code, drawn square by square (ZXing's encoder) */
@Composable
fun VeraQrCode(text: String, modifier: Modifier) {
    val matrix = remember(text) {
        runCatching {
            QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 0))
        }.getOrNull()
    }
    Canvas(modifier.semantics { contentDescription = "QR code to scan" }) {
        val m = matrix ?: return@Canvas
        val cell = size.width / m.width
        for (y in 0 until m.height) for (x in 0 until m.width) if (m.get(x, y)) {
            // whole pixels, so two squares side by side leave no seam between them
            val left = round(x * cell)
            val top = round(y * cell)
            drawRect(Color.Black, Offset(left, top), Size(round((x + 1) * cell) - left, round((y + 1) * cell) - top))
        }
    }
}
