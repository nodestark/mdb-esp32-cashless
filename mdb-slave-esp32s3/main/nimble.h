#ifndef NIMBLE_H
#define NIMBLE_H

#define PAX_REPORT_INTERVAL_SEC     (60*60)         // 1 hora
#define PAX_SCAN_DURATION_SEC       (7)             // 7 segundos
#define PAX_SCAN_INTERVAL_US        (5*60*1000000)  // 5 minutos
#define PAX_CLOCK_VALID_EPOCH       (1700000000)    // relógio válido (NTP) a partir de 2023-11

void ble_notify_send(char *notification, int notification_length);
void ble_init(char *deviceName, void* ble_event_handler_, void* ble_pax_event_handler_);
void ble_set_device_name(char *deviceName);

void ble_scan_start(void *arg);
void ble_pax_tick(void *arg);
void ble_scan_stop(void);

#endif