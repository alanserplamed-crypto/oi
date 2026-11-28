package com.parentalplatform.child

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Spinner
import android.widget.ArrayAdapter
import android.widget.TextView
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import okio.BufferedSink
import okio.source
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * Authorised file sharing. Files reach the guardian ONLY when the user picks them here with the official
 * system pickers (Photo Picker / Storage Access Framework) or shares them via the Android share sheet.
 * No storage permission is requested; the app never browses the gallery or other apps' private folders.
 */
class ShareActivity : Activity() {
    private val picked = mutableListOf<Uri>()
    private lateinit var list: LinearLayout
    private lateinit var status: TextView
    private lateinit var note: EditText
    private lateinit var category: Spinner
    private val categories = listOf("auto", "photo", "video", "document", "audio", "other")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!Store(this).isPaired) { finish(); return }
        collectShared(intent)
        render()
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); setIntent(intent); collectShared(intent); render() }

    @Suppress("DEPRECATION")
    private fun collectShared(i: Intent) {
        when (i.action) {
            Intent.ACTION_SEND -> (i.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))?.let { picked += it }
            Intent.ACTION_SEND_MULTIPLE -> i.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.let { picked += it }
        }
    }

    private fun render() {
        setContentView(column {
            text("Compartilhar arquivos com os responsáveis", 22f, bold = true)
            intent.getStringExtra("requestMessage")?.takeIf { it.isNotBlank() }?.let { text("Pedido dos responsáveis: \"$it\"", 16f) }
            text("Só os arquivos que você escolher aqui serão enviados. Eles ficam criptografados no servidor e você pode parar de compartilhar a qualquer momento.", 14f)
            if (Build.VERSION.SDK_INT >= 33) button("🖼 Escolher fotos/vídeos (seletor do sistema)") {
                @Suppress("DEPRECATION") startActivityForResult(Intent(MediaStore.ACTION_PICK_IMAGES).putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, 10), REQ_PICK)
            }
            button("📄 Escolher arquivos (documentos, fotos, vídeos…)") {
                @Suppress("DEPRECATION") startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), REQ_PICK)
            }
            list = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }.also { addView(it) }
            text("Categoria", 14f, bold = true)
            category = Spinner(context).apply { adapter = ArrayAdapter(context, android.R.layout.simple_spinner_dropdown_item, categories) }.also { addView(it) }
            intent.getStringExtra("category")?.let { c -> categories.indexOf(c).takeIf { it >= 0 }?.let { category.setSelection(it) } }
            text("Nota (opcional)", 14f, bold = true)
            note = EditText(context).apply { hint = "ex.: lição de matemática" }.also { addView(it) }
            button("⬆ Enviar selecionados") { upload() }
            status = text("", 14f)
            text("Meus arquivos compartilhados", 18f, bold = true)
            val mine = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }.also { addView(it) }
            loadMine(mine)
        })
        renderPicked()
    }

    private fun meta(u: Uri): Triple<String, Long, String> {
        var name = "arquivo"; var size = -1L
        runCatching { contentResolver.query(u, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c -> if (c.moveToFirst()) { name = c.getString(0) ?: name; size = if (c.isNull(1)) -1 else c.getLong(1) } } }
        return Triple(name, size, contentResolver.getType(u) ?: "application/octet-stream")
    }

    private fun renderPicked() {
        list.removeAllViews()
        if (picked.isEmpty()) { list.text("Nenhum arquivo selecionado.", 14f); return }
        picked.forEach { u -> val (n, s, m) = meta(u); list.text("• $n — $m — ${if (s >= 0) "%.1f KB".format(s / 1024.0) else "?"}", 14f) }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION") super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_PICK || resultCode != RESULT_OK || data == null) return
        data.clipData?.let { cd -> for (i in 0 until cd.itemCount) picked += cd.getItemAt(i).uri } ?: data.data?.let { picked += it }
        renderPicked()
    }

    private fun autoCategory(mime: String) = when {
        mime.startsWith("image/") -> "photo"; mime.startsWith("video/") -> "video"; mime.startsWith("audio/") -> "audio"
        mime.startsWith("text/") || mime == "application/pdf" || mime.contains("document") || mime.contains("sheet") || mime.contains("presentation") || mime.contains("msword") -> "document"
        else -> "other"
    }

    private fun upload() {
        if (picked.isEmpty()) { status.text = "Selecione ao menos um arquivo."; return }
        val store = Store(this)
        val chosenCat = category.selectedItem as String
        val noteText = note.text.toString().take(300)
        val items = picked.toList()
        status.text = "Enviando ${items.size} arquivo(s)…"
        thread {
            var ok = 0
            val errors = mutableListOf<String>()
            for (u in items) {
                val (name, size, mime) = meta(u)
                val cat = if (chosenCat == "auto") autoCategory(mime) else chosenCat
                val url = (store.server!!.trimEnd('/') + "/v1/device/files").toHttpUrl().newBuilder()
                    .addQueryParameter("name", name.take(255)).addQueryParameter("mime", mime.take(100)).addQueryParameter("category", cat)
                    .apply { if (noteText.isNotBlank()) addQueryParameter("note", noteText) }.build()
                val body = object : RequestBody() {
                    override fun contentType() = "application/octet-stream".toMediaType()
                    override fun contentLength() = size
                    override fun writeTo(sink: BufferedSink) { contentResolver.openInputStream(u)!!.source().use { sink.writeAll(it) } }
                }
                val req = Request.Builder().url(url).header("Authorization", "Bearer ${store.token}").post(body).build()
                runCatching { Api.client.newCall(req).execute().use { r -> if (!r.isSuccessful) error("HTTP ${r.code}: ${r.body?.string()?.take(120)}") } }
                    .onSuccess { ok++; AppLog.i("files", "shared $mime ${size}B as $cat") }
                    .onFailure { errors += "$name: ${it.message}"; AppLog.e("files", "upload failed ($mime, ${size}B)", it) }
            }
            runOnUiThread {
                status.text = "Enviados: $ok/${items.size}" + if (errors.isNotEmpty()) "\nFalhas:\n" + errors.joinToString("\n") else ""
                if (ok > 0) { picked.clear(); render(); status.text = "Enviados: $ok/${items.size}" }
            }
        }
    }

    private fun loadMine(box: LinearLayout) {
        val store = Store(this)
        thread {
            val r = runCatching { Api(store.server!!, store.token).get("/v1/device/files").getJSONArray("files") }
            runOnUiThread {
                r.onFailure { box.text("Não foi possível carregar: ${it.message}", 14f) }
                r.onSuccess { arr ->
                    if (arr.length() == 0) box.text("Nada compartilhado.", 14f)
                    for (i in 0 until arr.length()) {
                        val f = arr.getJSONObject(i)
                        box.text("${f.getString("name")} (${f.getString("category")}, ${"%.1f KB".format(f.getDouble("size") / 1024)})", 14f)
                        box.button("Parar de compartilhar (apagar do servidor)") { revoke(f.getString("id")) }
                    }
                }
            }
        }
    }

    private fun revoke(id: String) {
        val store = Store(this)
        thread {
            val ok = runCatching {
                val req = Request.Builder().url(store.server!!.trimEnd('/') + "/v1/device/files/$id").header("Authorization", "Bearer ${store.token}").delete().build()
                Api.client.newCall(req).execute().use { it.isSuccessful }
            }.getOrDefault(false)
            AppLog.i("files", "revoke $ok")
            runOnUiThread { render(); status.text = if (ok) "Compartilhamento removido." else "Falha ao remover." }
        }
    }

    companion object { private const val REQ_PICK = 21 }
}
