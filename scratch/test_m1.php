<?php
$_GET['machine'] = 'BHS';
$_GET['month'] = '1';
ob_start();
include __DIR__ . '/../api.php';
$out = ob_get_clean();
echo "Out length: " . strlen($out) . "\n";
echo "Out starts with: " . substr($out, 0, 100) . "\n";
$json = json_decode($out, true);
echo "JSON error: " . json_last_error_msg() . "\n";
