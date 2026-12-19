FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    NLTK_DATA=/usr/local/share/nltk_data \
    GEOMIND_ENV=production
WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt \
 && python -m nltk.downloader -d "$NLTK_DATA" stopwords wordnet omw-1.4 \
 && python -c "import os,zipfile; b=os.path.join(os.environ['NLTK_DATA'],'corpora'); [zipfile.ZipFile(os.path.join(b,n+'.zip')).extractall(b) for n in ('wordnet','omw-1.4')]"
COPY . .
# Train inside the image so the model and the text preprocessing come from the same environment
RUN python train.py
RUN useradd -r -u 10001 appuser && chown -R appuser /app
USER appuser
EXPOSE 5001
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "5001"]
