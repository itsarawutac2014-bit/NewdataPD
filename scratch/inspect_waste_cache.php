<?php
$data = json_decode(file_get_contents(__DIR__ . '/../data/waste_cache_2026.json'), true);
echo "Top level keys: " . implode(', ', array_keys($data)) . "\n";
echo "Items count: " . count($data['items'] ?? []) . "\n";
echo "Sample item keys: " . implode(', ', array_keys($data['items']['BHS_11'] ?? [])) . "\n";
echo "MachineShared keys: " . implode(', ', array_keys($data['machineShared'] ?? [])) . "\n";
