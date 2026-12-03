package com.chessprobe.domain

/** Stage of the game an occurrence was played in, as classified from its position and ply. */
enum class GamePhase {
    OPENING,
    MIDDLEGAME,
    ENDGAME,
}
