package com.chessprobe.domain

import com.chessprobe.service.GameOutcomeNormalizer
import com.chessprobe.service.PgnHeaderTagReader

/** Sets the outcome the way the importer does, for games a test seeds directly. */
fun Game.withStoredOutcome(): Game =
    apply { whiteOutcome = GameOutcomeNormalizer(PgnHeaderTagReader()).normalize(this, "WHITE", "unused").outcome }
