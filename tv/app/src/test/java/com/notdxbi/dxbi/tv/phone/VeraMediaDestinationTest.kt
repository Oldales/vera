package com.notdxbi.dxbi.tv.phone

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VeraMediaDestinationTest {
    @Test fun checksEveryFolderAndEncodedWord() {
        val ordinary = VeraMediaDestination("Arrival", false)
        for (path in listOf("/v1porn2/", "/v1porn2///", "/XXX/video", "/%2558%2558%2558.mp4", "/%25/XXX.avi", "/Ｂｒａｚｚｅｒｓ.mov",
            "/file.1080pXXX.mkv", "/Porn2160p", "/VR180/video", "/LR%20180.mkv", "/a%2fxxx%2ffilm")) {
            assertFalse(path, ordinary.permits(path))
        }
        assertTrue(ordinary.permits("/Arrival.2016.1080p.web.mkv"))
        assertTrue(ordinary.permits("/documentary/sporn.mkv"))
        for (tag in listOf("VR-180", "VR_180", "VR.180", "VR 180", "VR-360", "LR180°", "180°_SBS",
            "Only.Fans", "Only-Fans", "Sex.Like.Real", "VR.in.Asia", "X.X.X", "P.O.R.N", "XXXVR", "VRXXX", "pornVR", "P\u200Born",
            "4KPorn", "UHDxxx", "HDRporn", "WEBxxx", "BluRayPorn", "HEVCxxx",
            "HDporn", "FHDxxx", "HDTVxxx", "DVDRipporn", "BDRipxxx", "REMUXporn", "10bitxxx", "PornHD", "XXXUHD", "pornWEBDL", "ArrivalUHDxxx")) {
            assertFalse(tag, ordinary.permits("/Arrival.2016." + tag + ".mkv"))
        }
        for (folder in listOf("xxx1clips2", "hentai2ep1", "onlyfans1set2", "porn1hd2", "xxx1porn2", "AB720pXXX9")) {
            assertFalse(folder, ordinary.permits("/" + folder + "/Arrival.mkv"))
        }
        for (token in listOf("AB7XXX9QZ", "k2porn4", "9AB7XXX9QZ", "AB123XXX9")) {
            assertTrue(ordinary.permits("/d/" + token + "/Arrival.2016.mkv"))
            assertFalse(ordinary.permits("/d/" + token))
        }
    }

    @Test fun exceptionsAreSpecificToThisTitle() {
        val namesake = VeraMediaDestination("xXx", false)
        assertTrue(namesake.permits("/XXX.2002.mkv"))
        assertTrue(namesake.permits("/X.X.X.2002.mkv"))
        assertTrue(VeraMediaDestination("X.X.X", false).permits("/xxx.2002.mkv"))
        assertTrue(VeraMediaDestination("VR-180", false).permits("/VR180.2016.mkv"))
        assertTrue(VeraMediaDestination("360", false).permits("/360.2011.mkv"))
        assertFalse(namesake.permits("/XXX.2002.porn.mkv"))
        assertTrue(VeraMediaDestination("Virtual Reality", false).permits("/VR180/video"))
        val allowed = VeraMediaDestination("Night", true)
        assertTrue(allowed.permits("/xxx/video.mkv"))
        assertFalse(allowed.permits("/LR180/video.mkv"))
    }
}
