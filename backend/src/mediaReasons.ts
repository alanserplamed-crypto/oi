/**
 * Single source of truth for why a live session stopped or was interrupted.
 * Devices and viewers send reason codes; the server derives the category shown to guardians.
 *  - voluntary: a person decided (child on the device, guardian in the panel, OS permission revoked by the user)
 *  - network:   connectivity (WebRTC/ICE, signaling WebSocket, reconnection timeout)
 *  - system:    the operating system stopped capture or the app (MediaProjection stop, camera taken, process killed)
 *  - policy:    rules of the platform (max duration, not accepted in time, device unlinked, admin access revoked, indicator hidden)
 *  - error:     bugs / unexpected failures (start failed, SDP error, server restart)
 * Codes may carry a detail after ':' (e.g. "process_killed:low_memory"); the prefix is what's classified.
 */
export type EndCategory = 'voluntary' | 'network' | 'system' | 'policy' | 'error' | 'other';

const TABLE: Record<string, { category: EndCategory; label: string }> = {
  ended_by_viewer: { category: 'voluntary', label: 'Encerrada pelo responsável no painel' },
  ended_on_device_notification: { category: 'voluntary', label: 'Encerrada no celular (botão ENCERRAR)' },
  declined_on_device: { category: 'voluntary', label: 'Recusada no celular' },
  dismissed_on_device: { category: 'voluntary', label: 'Pedido fechado no celular sem resposta' },
  os_permission_denied: { category: 'voluntary', label: 'Permissão do Android negada no celular' },
  notifications_permission_denied: { category: 'voluntary', label: 'Permissão de notificações negada (o aviso de transmissão é obrigatório)' },
  screen_capture_dialog_denied: { category: 'voluntary', label: 'Captura de tela recusada no diálogo do Android' },
  permission_revoked: { category: 'voluntary', label: 'Permissão revogada nas configurações do Android' },
  process_force_stopped: { category: 'voluntary', label: 'App forçado a parar pelo usuário' },

  webrtc_connection_failed: { category: 'network', label: 'Falha na conexão WebRTC' },
  webrtc_connect_timeout: { category: 'network', label: 'Conexão WebRTC não se estabeleceu a tempo' },
  reconnect_timeout: { category: 'network', label: 'Reconexão não concluída dentro do prazo' },
  signaling_lost: { category: 'network', label: 'Celular ficou sem contato com o servidor' },
  device_disconnected: { category: 'network', label: 'Celular desconectou do servidor' },
  viewer_disconnected: { category: 'network', label: 'Painel do responsável desconectou' },

  screen_projection_stopped_by_system: { category: 'system', label: 'O Android encerrou o compartilhamento de tela' },
  camera_unavailable: { category: 'system', label: 'Câmera indisponível (em uso por outro app ou desligada pelo sistema)' },
  capture_lost: { category: 'system', label: 'A captura parou no celular' },
  process_killed: { category: 'system', label: 'O Android encerrou o app' },
  service_destroyed: { category: 'system', label: 'O serviço de transmissão foi destruído pelo sistema' },

  max_duration: { category: 'policy', label: 'Duração máxima atingida' },
  not_accepted_in_time: { category: 'policy', label: 'Não aceita em 60 s' },
  device_unlinked: { category: 'policy', label: 'Dispositivo desvinculado' },
  admin_access_revoked: { category: 'policy', label: 'Acesso administrativo revogado pela família' },
  indicator_hidden: { category: 'policy', label: 'Notificação de transmissão desativada no celular (indicador obrigatório)' },

  start_failed: { category: 'error', label: 'Falha ao iniciar a captura' },
  sdp_error: { category: 'error', label: 'Erro na negociação WebRTC' },
  server_restarted: { category: 'error', label: 'Servidor reiniciado durante a sessão' },
  app_crashed: { category: 'error', label: 'O app travou ou fechou com erro' },
  unknown_session: { category: 'error', label: 'Sessão desconhecida no servidor' },
};

/** Interruption causes (session still alive, waiting to recover). */
export const INTERRUPTION_LABELS: Record<string, string> = {
  device_disconnected: 'Celular sem conexão com o servidor',
  viewer_disconnected: 'Painel do responsável desconectado',
  peer_disconnected: 'Conexão de mídia instável',
  peer_failed: 'Conexão de mídia caiu — reconectando',
  network_changed: 'Celular trocou de rede',
  camera_disconnected: 'Câmera tomada por outro app ou pelo sistema',
  camera_error: 'Erro na câmera',
  captured_app_hidden: 'O app compartilhado não está visível (compartilhamento de um único app)',
};

export function classify(reason: string): { category: EndCategory; label: string } {
  const key = reason.split(':')[0] ?? reason;
  return TABLE[key] ?? { category: 'other', label: reason };
}

/** Category -> final session status. Declines/expiry keep their own status. */
export function statusFor(category: EndCategory): 'ended' | 'failed' {
  return category === 'voluntary' || category === 'policy' || category === 'other' ? 'ended' : 'failed';
}

export const REASON_TABLE = TABLE;
