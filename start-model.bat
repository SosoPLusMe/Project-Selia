@echo off
rem Starts an AI model with llama.cpp. Change MODEL to any GGUF model on
rem Hugging Face (user/repo:size), or use  -m "C:\path\to\your-model.gguf"
rem in place of  -hf %MODEL%  below. It downloads the first time.
rem
rem Not using llama.cpp? Skip this file and set LLM_URL in my_settings.py.
set MODEL=unsloth/gemma-4-E4B-it-GGUF:Q4_K_M

where llama-server >nul 2>nul
if errorlevel 1 (
    echo llama-server wasn't found. Install it with:   winget install llama.cpp
    echo Then open this again.
    pause
    exit /b 1
)
rem  -c 8192      how much text it can look at; plenty for stream chat
rem  -np 2 -kvu   two answers at a time, sharing that space
rem  -ub 256      a smaller working area, which leaves more graphics memory for OBS
llama-server -hf %MODEL% -c 8192 -np 2 -kvu -ub 256 --port 8080
pause
