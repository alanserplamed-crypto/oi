package com.parentalplatform.child

import android.content.Context
import android.graphics.Typeface
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/** Tiny programmatic UI helpers (keeps the agent free of AppCompat/Material dependencies). */
fun Context.column(pad: Int = 48, block: LinearLayout.() -> Unit): ScrollView = ScrollView(this).apply {
    addView(LinearLayout(this@column).apply { orientation = LinearLayout.VERTICAL; setPadding(pad, pad, pad, pad); block() })
}
fun LinearLayout.text(s: String, size: Float = 16f, bold: Boolean = false): TextView = TextView(context).apply {
    text = s; textSize = size; if (bold) setTypeface(typeface, Typeface.BOLD); setPadding(0, 12, 0, 12)
}.also { addView(it) }
fun LinearLayout.button(s: String, onClick: (View) -> Unit): Button = Button(context).apply { text = s; setOnClickListener(onClick) }.also { addView(it) }
fun LinearLayout.center() { gravity = Gravity.CENTER_HORIZONTAL }
