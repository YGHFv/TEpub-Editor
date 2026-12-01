package com.tepubeditor.app

/** Persist the preference, not the last resolved system color. */
data class Appearance(val theme: String = "system", val palette: String = "warm") {
  fun isDark(systemDark: Boolean): Boolean = when (theme) {
    "dark" -> true
    "light" -> false
    else -> systemDark
  }

  fun color(systemDark: Boolean): Int = when {
    palette == "classic" && isDark(systemDark) -> 0xff191e26.toInt()
    palette == "classic" -> 0xffeef4f8.toInt()
    isDark(systemDark) -> 0xff1b1a18.toInt()
    else -> 0xfff4f2ef.toInt()
  }

  companion object {
    fun normalized(theme: String?, palette: String?) = Appearance(
      if (theme in listOf("light", "dark", "system")) theme!! else "system",
      if (palette == "classic") "classic" else "warm",
    )
  }
}
