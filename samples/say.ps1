param($txt,$wav)
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice('Microsoft Zira Desktop'); $s.Rate = -1
$s.SetOutputToWaveFile($wav); $s.Speak((Get-Content $txt -Raw)); $s.SetOutputToNull()
