package com.tepubeditor.app

import org.junit.Assert.assertEquals
import org.junit.Test

class AppearanceTest {
  @Test fun explicitThemeWinsOverSystem() {
    for (systemDark in listOf(false, true)) {
      assertEquals(0xfff4f2ef.toInt(), Appearance("light", "warm").color(systemDark))
      assertEquals(0xff1b1a18.toInt(), Appearance("dark", "warm").color(systemDark))
      assertEquals(0xffeef4f8.toInt(), Appearance("light", "classic").color(systemDark))
      assertEquals(0xff191e26.toInt(), Appearance("dark", "classic").color(systemDark))
    }
  }

  @Test fun systemThemeKeepsTrackingAndInvalidSettingsFallBack() {
    assertEquals(0xffeef4f8.toInt(), Appearance("system", "classic").color(false))
    assertEquals(0xff191e26.toInt(), Appearance("system", "classic").color(true))
    assertEquals(Appearance(), Appearance.normalized(null, "invalid"))
    assertEquals(Appearance(), Appearance.normalized("invalid", null))
  }
}
